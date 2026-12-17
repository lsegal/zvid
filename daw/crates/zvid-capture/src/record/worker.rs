//! The recording thread: encodes queued frames and audio and writes them to
//! the capture file.

mod audio;
mod finish;
mod output;
mod video;

use std::collections::VecDeque;
use std::fs::File;
use std::path::PathBuf;
use std::sync::Arc;

use zvidlib::Codec;
use zvidlib::EncodedSample;
use zvidlib::mp4::{Mp4TrackConfig, Mp4TrackFormat};

use super::encoder::{self, AudioStream, EncodedFrame, VideoEncoderChoice, VideoStream};
use super::fmp4::{FragmentedWriter, Track};
use super::queue::{Item, Shared};
use super::timing::{AudioClock, VideoClock};
use super::{AudioBlock, AudioFormat, COVER_SEC, PRE_ROLL_SEC, RecordError, Recorded, log};
use crate::format::{FormatPreference, Rational};

pub(super) struct Worker {
    pub(super) path: PathBuf,
    pub(super) filename: String,
    pub(super) fps: Rational,
    pub(super) audio: Option<AudioFormat>,
    pub(super) choice: VideoEncoderChoice,
    pub(super) max_size: FormatPreference,
    pub(super) shared: Arc<Shared>,
}

/// The video stream once the first frame has opened an encoder.
struct Video {
    encoder: VideoStream,
    clock: VideoClock,
    /// Encoder indexes and grid slots of frames submitted to the encoder
    /// and not yet returned.
    in_flight: VecDeque<(u64, u64)>,
    /// The encoder index of the next frame submitted.
    next_index: u64,
    /// The last encoded frame, held until the next one gives its duration.
    pending: Option<(u64, EncodedFrame)>,
    written_slots: u64,
    /// Set once a frame no longer fits the encoder and was letterboxed.
    letterboxed: bool,
    /// Whether the latest frame was letterboxed.
    letterboxing: bool,
}

struct Audio {
    encoder: AudioStream,
    format: AudioFormat,
    clock: AudioClock,
    packets: u64,
    pre_roll: VecDeque<AudioBlock>,
    pre_roll_frames: usize,
}

/// The MP4 once its header can be written, or samples waiting for it.
enum Output {
    Waiting {
        file: File,
        /// The audio track, when an AAC encoder opened.
        audio_track: Option<Track>,
        video: Vec<EncodedSample>,
        audio: Vec<EncodedSample>,
    },
    Writing(FragmentedWriter),
    Failed,
}

impl Worker {
    pub(super) fn run(self, file: File) -> Result<Recorded, RecordError> {
        let mut audio = self.audio.and_then(|format| self.open_audio(format));
        let audio_track = audio.as_ref().map(|audio| Track {
            config: Mp4TrackConfig {
                encoder: encoder::encoder_config(
                    Codec::Aac,
                    audio.encoder.sample_rate(),
                    audio.encoder.decoder_config(),
                ),
                format: Mp4TrackFormat::Audio {
                    channels: audio.format.channels,
                },
            },
            priming: audio.encoder.priming(),
        });
        let mut video: Option<Video> = None;
        let mut output = Output::Waiting {
            file,
            audio_track,
            video: Vec::new(),
            audio: Vec::new(),
        };
        let mut failed = false;
        while let Some(item) = self.shared.pop() {
            if failed {
                continue;
            }
            let result = match item {
                Item::Frame(frame) => self.on_frame(&frame, &mut video, &mut audio, &mut output),
                Item::Audio(block) => match (&mut audio, &video) {
                    (Some(audio), Some(video)) => self.on_audio(block, video, audio, &mut output),
                    (Some(audio), None) => {
                        audio.hold(block);
                        Ok(())
                    }
                    (None, _) => Ok(()),
                },
            };
            if let Err(error) = result {
                self.shared.stats().error = Some(error);
                failed = true;
            }
        }
        self.finish(video, audio, output)
    }

    fn open_audio(&self, format: AudioFormat) -> Option<Audio> {
        match AudioStream::open(format.sample_rate, format.channels) {
            Ok(encoder) => {
                self.shared.stats().audio_encoder = Some(encoder.name());
                Some(Audio {
                    encoder,
                    format,
                    clock: AudioClock::new(format.sample_rate),
                    packets: 0,
                    pre_roll: VecDeque::new(),
                    pre_roll_frames: 0,
                })
            }
            Err(reason) => {
                let warning = format!("recording video only: no AAC encoder ({reason})");
                log(&warning);
                self.shared.stats().warnings.push(warning);
                None
            }
        }
    }
}

impl Audio {
    /// Keeps a block until file time zero is known, dropping the oldest
    /// beyond the pre-roll limit.
    fn hold(&mut self, block: AudioBlock) {
        let channels = usize::from(self.format.channels);
        self.pre_roll_frames += block.samples.len() / channels;
        self.pre_roll.push_back(block);
        let limit = (f64::from(self.format.sample_rate) * PRE_ROLL_SEC) as usize;
        while self.pre_roll_frames > limit {
            let Some(old) = self.pre_roll.pop_front() else {
                break;
            };
            self.pre_roll_frames -= old.samples.len() / channels;
        }
    }
}

/// The file time of the cover frame in a recording `duration_sec` long.
pub(super) fn cover_sec(duration_sec: f64) -> f64 {
    COVER_SEC.min(duration_sec / 2.0)
}

/// Takes the grid slot of the frame submitted to the encoder as `index`,
/// and counts the frames before it that the encoder dropped.
pub(super) fn take_slot(
    in_flight: &mut VecDeque<(u64, u64)>,
    index: u64,
) -> Result<(u64, u64), String> {
    let mut dropped = 0;
    while let Some(&(submitted, slot)) = in_flight.front() {
        if submitted > index {
            break;
        }
        in_flight.pop_front();
        if submitted == index {
            return Ok((slot, dropped));
        }
        dropped += 1;
    }
    Err(format!(
        "the video encoder returned frame {index}, which isn't in flight"
    ))
}
