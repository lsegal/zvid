//! Recording: encodes an armed capture to an MP4 in the record root.
//!
//! A [`Recorder`] owns one capture file. Frames from the capture callback
//! and audio blocks from the control thread are queued without blocking and
//! encoded on the recorder's own thread:
//!
//! - **Video** is HEVC Main from zvidlib, which uses the platform's
//!   hardware encoder where there is one and falls back to software (see
//!   [`encoder`]). Frames are placed on a constant-frame-rate grid at the
//!   camera's rate, timed from their capture timestamps relative to the
//!   first frame (file time zero). Frames are rotated upright
//!   ([`Frame::upright`]) and scaled down to fit
//!   [`RecordConfig::max_size`] before encoding. A file keeps the
//!   orientation and size of its first frame: when the camera turns, later
//!   frames are letterboxed into it and [`RecordStats::letterboxing`] is
//!   set, so the caller can start the next take in a new file.
//! - **Audio** is AAC-LC of the plugin's input bus from zvidlib, aligned to
//!   the same clock. Without an AAC encoder the file is video only.
//! - **Muxing** writes a fragmented MP4 while recording, one synced
//!   fragment a second, so a crash leaves a playable file. [`Recorder::stop`]
//!   remuxes it with zvidlib's `Mp4Muxer` into an ordinary MP4, with a
//!   poster frame as cover art so file browsers show a thumbnail without
//!   an HEVC or AV1 decoder.
//!
//! When the encoder falls behind, frames are dropped at the queue and
//! counted in [`RecordStats::frames_dropped`].

mod encoder;
mod fmp4;
mod poster;
mod queue;
mod resample;
mod timing;
mod worker;

use std::fmt;
use std::fs::{File, OpenOptions};
use std::future::Future;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::task::{Context, Poll, Wake, Waker};
use std::thread::JoinHandle;

use zvid_daw_core::{LocalTime, RecordRoot, next_capture_filename};

use crate::clock::HostTime;
use crate::format::{FormatPreference, Rational};
use crate::frame::Frame;

pub use encoder::{EncoderInfo, VideoEncoderChoice};
pub use poster::poster_jpeg;
pub use timing::{AUDIO_TOLERANCE_SEC, AudioClock, Placement, VideoClock};

use queue::{QueueState, Shared};
use worker::Worker;

/// Frames the queue holds before new ones are dropped: a few frames of
/// slack for encoder jitter, not a backlog.
const FRAME_QUEUE: usize = 8;
/// While the first frame opens the encoder (which takes a moment for
/// hardware encoders), the queue holds up to this many frames and bytes.
const WARM_UP_FRAMES: usize = 60;
const WARM_UP_BYTES: usize = 128 << 20;
/// Audio the queue holds before blocks are dropped, in seconds.
const AUDIO_QUEUE_SEC: f64 = 2.0;
/// Audio held while waiting for the first frame (file time zero).
const PRE_ROLL_SEC: f64 = 2.0;
/// How much video each crash-safe fragment holds, in seconds.
const FRAGMENT_SEC: u64 = 1;
/// The finished file's cover art, which file browsers show as its
/// thumbnail: the frame this far in, or the middle of shorter recordings.
const COVER_SEC: f64 = 1.0;
/// The cover's longer edge at most, in pixels.
const COVER_EDGE: u32 = 640;

/// The audio stream recorded with the video.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AudioFormat {
    pub sample_rate: u32,
    /// 1 or 2; blocks are interleaved.
    pub channels: u16,
}

/// Settings for [`Recorder::start`].
#[derive(Clone, Debug)]
pub struct RecordConfig {
    /// Directory to record into; created if missing.
    pub root: RecordRoot,
    /// Per-instance capture counter (`NN` in the file name).
    pub counter: u32,
    /// Local wall-clock time at arm, for the file name.
    pub armed_at: LocalTime,
    /// The camera's frame rate (see [`crate::Selection`]).
    pub fps: Rational,
    /// The input bus format, or `None` to record video only.
    pub audio: Option<AudioFormat>,
    pub video_encoder: VideoEncoderChoice,
    /// The largest frame size to record; only its size limits are used.
    /// Bigger frames, from a camera that only offers modes above it, are
    /// scaled down to fit. Pass the capture's [`FormatPreference`] (by
    /// default 1080p) so recordings never exceed it.
    pub max_size: FormatPreference,
}

/// A block of input-bus audio.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct AudioBlock {
    /// Host time the first frame was heard, if known. Untimed blocks follow
    /// the previous block.
    pub host_time: Option<HostTime>,
    /// Interleaved samples, `channels` per frame.
    pub samples: Vec<f32>,
}

/// Maps capture time to file time: the frame captured at `host_time` is at
/// `file_sec` in the file.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct FrameClock {
    pub host_time: HostTime,
    pub file_sec: f64,
}

/// Counters for a recording, for the UI footer and logs.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RecordStats {
    /// Frames handed to the recorder.
    pub frames_received: u64,
    /// Frames encoded into the file.
    pub frames_written: u64,
    /// Frames dropped because the encoder fell behind.
    pub frames_dropped: u64,
    /// Frames dropped because the camera delivered two for one grid slot.
    pub frames_skipped: u64,
    /// Audio blocks dropped because the queue was full.
    pub audio_blocks_dropped: u64,
    /// Frames of silence inserted and skipped to keep audio in sync.
    pub audio_frames_inserted: u64,
    pub audio_frames_skipped: u64,
    /// The latest frame written; `None` before the first.
    pub frame_clock: Option<FrameClock>,
    /// The video encoder zvidlib chose, once the first frame arrives.
    pub video_encoder: Option<EncoderInfo>,
    /// The recorded picture size, upright, once the first frame arrives.
    /// It is portrait for a portrait camera, and stays as it is when the
    /// camera turns mid-recording.
    pub dimensions: Option<(u32, u32)>,
    /// Whether the latest frame no longer fits `dimensions` and was
    /// letterboxed into it, because the camera turned since the file
    /// started. A file for the camera's new orientation starts afresh.
    pub letterboxing: bool,
    pub audio_encoder: Option<&'static str>,
    /// Problems that didn't stop the recording, such as a missing AAC
    /// encoder or skipped encoder candidates.
    pub warnings: Vec<String>,
    /// The error that stopped encoding, if any. The file keeps what was
    /// written before it.
    pub error: Option<String>,
}

/// A finished recording.
#[derive(Clone, Debug, PartialEq)]
pub struct Recorded {
    /// The file name relative to the record root: the only path to store.
    pub filename: String,
    pub dimensions: (u32, u32),
    pub fps: Rational,
    pub duration_sec: f64,
    pub codec: &'static str,
    pub has_audio: bool,
    /// Host time of file time zero.
    pub zero: HostTime,
    pub stats: RecordStats,
}

#[derive(Debug)]
pub enum RecordError {
    Io(io::Error),
    /// The file couldn't be placed in the record root.
    Path(String),
    /// No frame was ever recorded; the empty file was removed.
    NoFrames,
    /// No video encoder accepted the camera's format.
    NoEncoder(String),
    /// Decoding a poster frame failed.
    Decode(String),
    /// The recording thread panicked.
    Panicked,
}

impl fmt::Display for RecordError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(error) => write!(f, "{error}"),
            Self::Path(message) => write!(f, "invalid record path: {message}"),
            Self::NoFrames => f.write_str("no frames were recorded"),
            Self::NoEncoder(reasons) => write!(f, "no video encoder is available: {reasons}"),
            Self::Decode(message) => write!(f, "could not decode a poster frame: {message}"),
            Self::Panicked => f.write_str("the recording thread panicked"),
        }
    }
}

impl std::error::Error for RecordError {}

impl From<io::Error> for RecordError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Records one capture file. Dropping it without [`Recorder::stop`] still
/// finishes the file.
pub struct Recorder {
    filename: String,
    path: PathBuf,
    shared: Arc<Shared>,
    worker: Option<JoinHandle<Result<Recorded, RecordError>>>,
}

impl Recorder {
    /// Creates the next free capture file in the record root and starts the
    /// recording thread. The file gets content once the first frame arrives.
    pub fn start(config: RecordConfig) -> Result<Self, RecordError> {
        std::fs::create_dir_all(&config.root.dir)?;
        let (file, path) = create_capture_file(&config.root, config.counter, config.armed_at)?;
        let filename = config
            .root
            .relative_filename(&path)
            .ok_or_else(|| RecordError::Path(path.display().to_string()))?;
        let fps = if config.fps.num > 0 && config.fps.den > 0 {
            config.fps.reduced()
        } else {
            Rational::new(30, 1)
        };
        let channels = config.audio.map_or(1, |audio| usize::from(audio.channels));
        let audio_capacity = config.audio.map_or(0, |audio| {
            (f64::from(audio.sample_rate) * AUDIO_QUEUE_SEC) as usize
        });
        let shared = Arc::new(Shared {
            queue: Mutex::new(QueueState::default()),
            ready: Condvar::new(),
            stats: Mutex::new(RecordStats::default()),
            audio_capacity,
            channels,
        });
        let worker = Worker {
            path: path.clone(),
            filename: filename.clone(),
            fps,
            audio: config.audio,
            choice: config.video_encoder,
            max_size: config.max_size,
            shared: Arc::clone(&shared),
        };
        let spawned = std::thread::Builder::new()
            .name("zvid-record".to_string())
            .spawn(move || worker.run(file));
        let worker = match spawned {
            Ok(worker) => worker,
            Err(error) => {
                let _ = std::fs::remove_file(&path);
                return Err(error.into());
            }
        };
        Ok(Self {
            filename,
            path,
            shared,
            worker: Some(worker),
        })
    }

    /// The capture file name relative to the record root.
    pub fn filename(&self) -> &str {
        &self.filename
    }

    /// The capture file's absolute path.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Queues a frame; returns false when it was dropped because the
    /// encoder is behind. Never blocks.
    pub fn push_frame(&self, frame: Arc<Frame>) -> bool {
        self.shared.push_frame(frame)
    }

    /// A callback for [`crate::CaptureConfig::on_frame`] that feeds this
    /// recorder.
    pub fn frame_sink(&self) -> impl FnMut(&Arc<Frame>) + Send + 'static {
        let shared = Arc::clone(&self.shared);
        move |frame| {
            shared.push_frame(Arc::clone(frame));
        }
    }

    /// Queues input-bus audio; returns false when it was dropped because
    /// the queue is full. Never blocks. Ignored for video-only recordings.
    pub fn push_audio(&self, block: AudioBlock) -> bool {
        self.shared.push_audio(block)
    }

    pub fn stats(&self) -> RecordStats {
        self.shared.stats().clone()
    }

    /// Stops recording, encodes what is queued and finalizes the file.
    pub fn stop(mut self) -> Result<Recorded, RecordError> {
        self.finish()
    }

    fn finish(&mut self) -> Result<Recorded, RecordError> {
        lock(&self.shared.queue).stopping = true;
        self.shared.ready.notify_all();
        match self.worker.take() {
            Some(worker) => worker.join().map_err(|_| RecordError::Panicked)?,
            None => Err(RecordError::Panicked),
        }
    }
}

impl Drop for Recorder {
    fn drop(&mut self) {
        if self.worker.is_some() {
            let _ = self.finish();
        }
    }
}

/// Opens the first unused capture file name for exclusive writing.
fn create_capture_file(
    root: &RecordRoot,
    counter: u32,
    at: LocalTime,
) -> Result<(File, PathBuf), RecordError> {
    loop {
        let name = next_capture_filename(counter, at, |name| {
            let path = root.path_of(name);
            path.exists() || fmp4::finalizing_path(&path).exists()
        });
        let path = root.path_of(&name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((file, path)),
            // Another instance took the name between the check and here.
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(error.into()),
        }
    }
}

/// Drives a zvidlib future to completion on this thread. Most finish
/// without waiting; zvidlib's Media Foundation encoders wait on a worker
/// thread and wake this one, so it sleeps rather than spinning meanwhile.
pub(crate) fn block_on<T>(future: impl Future<Output = T>) -> T {
    struct Unpark(std::thread::Thread);
    impl Wake for Unpark {
        fn wake(self: Arc<Self>) {
            self.0.unpark();
        }
    }
    let waker = Waker::from(Arc::new(Unpark(std::thread::current())));
    let mut context = Context::from_waker(&waker);
    let mut future = std::pin::pin!(future);
    loop {
        if let Poll::Ready(value) = future.as_mut().poll(&mut context) {
            return value;
        }
        // The timeout covers a future that returns pending without waking.
        std::thread::park_timeout(std::time::Duration::from_millis(1));
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Logs to stderr and, when `ZVID_DAW_LOG` names a file, appends there too,
/// as the format layers do.
fn log(message: &str) {
    use std::io::Write;
    let line = format!("[zvid-record] {message}\n");
    let _ = io::stderr().write_all(line.as_bytes());
    if let Some(path) = std::env::var_os("ZVID_DAW_LOG")
        && let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path)
    {
        let _ = file.write_all(line.as_bytes());
    }
}

#[cfg(test)]
mod tests;
