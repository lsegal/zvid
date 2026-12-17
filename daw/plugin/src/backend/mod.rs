//! The editor's [`Backend`], over camera capture, recording and the take
//! log.
//!
//! - **Cameras** come from `zvid-capture`. A hot-plug watcher keeps the
//!   list current and emits `camerasChanged`.
//! - **Selection** opens the camera for preview and stores the choice in
//!   the plugin state. The stored choice is restored, by unique ID and then
//!   by name, when the backend starts and whenever the host loads a state
//!   with a different choice.
//! - **Capture**: [`Backend::arm`] starts a capture file and sends
//!   [`Command::Arm`] to the format layer's control thread, which turns
//!   play/stop spans into takes. Frames go to the file while armed, and the
//!   file's frame clock is forwarded as [`Command::FrameClock`]. The
//!   takes are stored at the size the file is recorded at, forwarded as
//!   [`Command::Dimensions`] once the first frame is encoded, so a
//!   portrait camera gives portrait takes. When the camera has turned
//!   since the file started, the next take starts a new file in the new
//!   orientation ([`Command::NextFile`]); a turn mid-take is letterboxed.
//!   [`Backend::disarm`] sends [`Command::Disarm`] and finalizes the file
//!   on a worker thread.
//! - **Audio**: the format layer's input-bus tap delivers blocks timed on
//!   the host clock. While armed they go to the file, whose audio format is
//!   the bus's sample rate at arm; otherwise they are discarded. Without a
//!   tap, or before the host has processed any audio, captures are video
//!   only.
//! - **Takes** the control thread opens and closes arrive as
//!   [`TakeChange`]s and become `takeOpened` and `takeClosed` events.
//! - **Live companion**: what the control thread last heard from it is in
//!   the status, so the editor follows Live's record buttons while it is
//!   connected.
//! - **Failures**: when the camera is unplugged, stops sending video, or
//!   the recorder fails, the capture stops, the footage so far is kept, and
//!   the editor gets an error status and an `error` event.
//!
//! Commands run on the editor's worker threads. A monitor thread owned by
//! the backend applies take changes, hot-plug events, recorder progress and
//! the Live companion's status, and moves tapped audio into the file;
//! shutting the backend down joins it, so it never outlives the instance or
//! the unloaded module.
//! None of this touches the audio thread.

mod audio;
mod camera;
mod capture;
mod local_time;
pub mod map;
mod monitor;
mod platform;
mod ui;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant, SystemTime};

use zvid_capture::record::{AudioFormat, FrameClock, RecordConfig, VideoEncoderChoice};
use zvid_capture::{Device, DeviceEvent, FormatPreference, Rational};
use zvid_daw_core::{
    AudioTap, CameraChoice, Capture, Command, RecordRoot, RecordRootKind, Recording,
    SharedLiveStatus, State, TakeChange,
};
pub use zvid_daw_ui::HostLink;
use zvid_daw_ui::mock::rfc3339_utc;
use zvid_daw_ui::{
    Backend, Camera, CaptureInfo, Channels, ErrorCode, LiveInfo, Status, TakeFile, TakeInfo,
    UiError, UiEvent, VideoFormat, takes_from_state,
};

pub use platform::{
    CameraSession, CaptureFile, DeviceSink, FrameSink, Platform, PreviewSink, System,
};

use monitor::monitor;

/// How often the monitor thread applies take changes, hot-plug events and
/// recorder progress, and drains the audio tap.
const TICK: Duration = Duration::from_millis(50);
/// An open camera that delivers no frame for this long has failed.
const STALL: Duration = Duration::from_secs(5);

pub struct CaptureBackend {
    platform: Arc<dyn Platform>,
    channels: Arc<Channels>,
    state: Arc<Mutex<State>>,
    commands: Sender<Command>,
    state_changed: Box<dyn Fn() + Send + Sync>,
    /// Where captures go while the Live set's directory is unknown.
    documents_root: RecordRoot,
    /// The Live companion's status, for the set directory.
    live: SharedLiveStatus,
    /// The last project root a capture armed with, to find project files
    /// while the companion is absent.
    project_root: Mutex<Option<RecordRoot>>,
    stall: Duration,
    /// Set by [`Backend::shutdown`]: the camera stays closed and commands
    /// fail.
    closed: AtomicBool,
    inner: Mutex<Inner>,
    /// The file frames are recorded to while armed. The capture thread
    /// reads it for every frame, so it has its own lock.
    recorder: Arc<Mutex<Option<Box<dyn CaptureFile>>>>,
    /// Locked before `recorder` when both are held.
    audio: Mutex<AudioIn>,
    /// The monitor thread, joined by [`Backend::shutdown`]. Hosts may
    /// unload the module as soon as the last instance is gone, so it must
    /// not still be running then.
    monitor: Mutex<Option<JoinHandle<()>>>,
}

/// The input bus, as it feeds the capture file.
#[derive(Default)]
struct AudioIn {
    tap: Option<AudioTap>,
    /// The capture file's audio format, while armed with audio.
    format: Option<AudioFormat>,
    /// A block at another sample rate was dropped during this capture.
    mismatched: bool,
}

#[derive(Default)]
struct Inner {
    devices: Vec<Device>,
    /// The chosen camera, whether or not it is open.
    selected: Option<Device>,
    camera: Option<OpenCamera>,
    error: Option<UiError>,
    capture: Option<Active>,
    /// Captures started by this instance, the `NN` in file names.
    captures: u32,
    /// The state's camera choice as last applied, to notice state loads.
    choice: Option<CameraChoice>,
    /// Bumped whenever the camera is opened or closed, so an open that was
    /// overtaken by another is discarded.
    generation: u64,
    /// The Live companion as last shown.
    live: Option<LiveInfo>,
}

struct OpenCamera {
    session: Box<dyn CameraSession>,
    /// The footer's format, turned to match [`OpenCamera::displayed`].
    format: VideoFormat,
    /// The latest frame's displayed size, set by the capture thread.
    displayed: Arc<Mutex<Option<(u32, u32)>>>,
    fps: Rational,
    /// Frames seen at `frames_at`, to notice a camera that stopped.
    frames: u64,
    frames_at: Instant,
}

/// The capture in progress.
struct Active {
    /// Where its files go, chosen at arm.
    root: RecordRoot,
    started: Instant,
    takes: u32,
    dropped: u64,
    clock: Option<FrameClock>,
    /// The current file's recorded size last sent as
    /// [`Command::Dimensions`].
    dimensions: Option<(u32, u32)>,
}

impl CaptureBackend {
    /// Starts the backend and its monitor thread, which lists the cameras
    /// and restores the camera stored in the state.
    pub fn start(platform: Arc<dyn Platform>, link: HostLink) -> Arc<Self> {
        Self::start_with(platform, link, STALL)
    }

    fn start_with(platform: Arc<dyn Platform>, link: HostLink, stall: Duration) -> Arc<Self> {
        let HostLink {
            state,
            commands,
            takes,
            state_changed,
            documents_root,
            live,
            audio,
        } = link;
        let backend = Arc::new(Self {
            platform,
            channels: Arc::new(Channels::new()),
            state,
            commands,
            state_changed,
            documents_root,
            live,
            project_root: Mutex::new(None),
            stall,
            closed: AtomicBool::new(false),
            inner: Mutex::new(Inner::default()),
            recorder: Arc::new(Mutex::new(None)),
            audio: Mutex::new(AudioIn {
                tap: audio,
                ..AudioIn::default()
            }),
            monitor: Mutex::new(None),
        });
        let weak = Arc::downgrade(&backend);
        let spawned = thread::Builder::new()
            .name("zvid-editor-backend".to_string())
            .spawn(move || monitor(weak, takes));
        match spawned {
            Ok(thread) => *lock(&backend.monitor) = Some(thread),
            Err(error) => log(&format!("could not start the backend thread: {error}")),
        }
        backend
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        lock(&self.inner)
    }

    fn emit(&self, event: &UiEvent) {
        self.channels.events.emit(event);
    }

    fn emit_status(&self) {
        self.emit(&UiEvent::Status(self.status()));
    }

    fn send(&self, command: Command) {
        if self.commands.send(command).is_err() {
            log("the plugin's control thread is gone; the command was dropped");
        }
    }

    /// The root a capture armed now records into: the Live set's
    /// `Recorded/ZVID` when the companion reports a saved set, else
    /// Documents. It is chosen once per capture, so the file stays put if
    /// the set is saved or moved mid-capture.
    fn capture_root(&self) -> RecordRoot {
        let root = RecordRoot::for_capture(self.live.set_dir().as_deref(), &self.documents_root);
        if root.kind == RecordRootKind::Project {
            *lock(&self.project_root) = Some(root.clone());
        }
        root
    }

    /// The directory a recording's file is under. Project files are looked
    /// up in the set's current directory, or the last one this instance
    /// recorded to while the companion is absent.
    fn root_of(&self, recording: &Recording, state_root: RecordRootKind) -> RecordRoot {
        match recording.record_root_or(state_root) {
            RecordRootKind::Documents => self.documents_root.clone(),
            RecordRootKind::Project => self
                .live
                .set_dir()
                .map(|dir| RecordRoot::project(&dir))
                .or_else(|| lock(&self.project_root).clone())
                // Unknown: the take is listed as missing.
                .unwrap_or_else(|| self.documents_root.clone()),
        }
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    fn check_open(&self) -> Result<(), UiError> {
        if self.is_closed() {
            Err(UiError::new(
                ErrorCode::InvalidRequest,
                "The plugin instance was removed.",
            ))
        } else {
            Ok(())
        }
    }
}

impl Drop for CaptureBackend {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Diagnostic log, like the format layers': stderr, plus the file named
/// by [`zvid_daw_core::LOG_ENV`] when set.
fn log(line: &str) {
    use std::io::Write;
    let line = format!("[zvid-backend] {line}\n");
    let _ = std::io::stderr().write_all(line.as_bytes());
    if let Some(path) = std::env::var_os(zvid_daw_core::LOG_ENV)
        && let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
    {
        let _ = file.write_all(line.as_bytes());
    }
}

#[cfg(test)]
pub(crate) mod tests;
