//! Writing samples to the crash-safe fragmented MP4.

use zvidlib::mp4::{Mp4TrackConfig, Mp4TrackFormat};
use zvidlib::{EncodedSample, Limits, VideoDimensions};

use super::{Output, Video, Worker};
use crate::record::FRAGMENT_SEC;
use crate::record::encoder;
use crate::record::fmp4::{FragmentedWriter, Track};

impl Worker {
    /// Writes a sample, creating the file header with the first video
    /// sample, and flushing a fragment each second.
    pub(super) fn write(
        &self,
        track: usize,
        sample: EncodedSample,
        video: Option<&Video>,
        output: &mut Output,
    ) -> Result<(), String> {
        match output {
            Output::Waiting {
                video: early_video,
                audio: early_audio,
                ..
            } => {
                if track == 0 {
                    early_video.push(sample);
                } else {
                    early_audio.push(sample);
                }
                let Some(video) = video else { return Ok(()) };
                let config = video.encoder.decoder_config();
                let Output::Waiting {
                    file,
                    audio_track,
                    video: early_video,
                    audio: early_audio,
                } = std::mem::replace(output, Output::Failed)
                else {
                    unreachable!()
                };
                let tracks = self.tracks(video, config, audio_track)?;
                let mut writer =
                    FragmentedWriter::create(file, tracks).map_err(|e| e.to_string())?;
                for sample in early_video {
                    writer.push(0, sample).map_err(|e| e.to_string())?;
                }
                if writer.tracks().len() > 1 {
                    for sample in early_audio {
                        writer.push(1, sample).map_err(|e| e.to_string())?;
                    }
                }
                *output = Output::Writing(writer);
                Ok(())
            }
            Output::Writing(writer) => {
                if track >= writer.tracks().len() {
                    return Ok(());
                }
                writer.push(track, sample).map_err(|e| e.to_string())?;
                // A fragment a second of either track, so audio still
                // reaches the disk if the camera goes away.
                let timescale = writer.tracks()[track].config.encoder.timescale;
                if writer.queued_ticks(track) >= FRAGMENT_SEC * u64::from(timescale) {
                    writer.flush_fragment().map_err(|e| e.to_string())?;
                }
                Ok(())
            }
            Output::Failed => Err("the capture file could not be written".to_string()),
        }
    }

    pub(super) fn tracks(
        &self,
        video: &Video,
        decoder_config: Vec<u8>,
        audio: Option<Track>,
    ) -> Result<Vec<Track>, String> {
        let (width, height) = video.encoder.dimensions();
        let dimensions =
            VideoDimensions::new(width, height, &Limits::default()).map_err(|e| e.to_string())?;
        let video = Track {
            config: Mp4TrackConfig {
                encoder: encoder::encoder_config(
                    video.encoder.codec(),
                    self.fps.num,
                    decoder_config,
                ),
                format: Mp4TrackFormat::Video(dimensions),
            },
            priming: 0,
        };
        Ok(std::iter::once(video).chain(audio).collect())
    }
}
