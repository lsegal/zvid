//! Flushing the encoders and finalizing the capture file.

use zvidlib::{CoverArt, CoverArtFormat};

use super::{Audio, Output, Video, Worker, cover_sec};
use crate::record::{COVER_EDGE, RecordError, Recorded, fmp4, log, poster};

impl Worker {
    pub(super) fn finish(
        self,
        mut video: Option<Video>,
        mut audio: Option<Audio>,
        mut output: Output,
    ) -> Result<Recorded, RecordError> {
        let mut gapless = None;
        let error = self.shared.stats().error.clone();
        if error.is_none()
            && let Some(video) = &mut video
        {
            let result = video
                .encoder
                .finish()
                .and_then(|frames| self.on_encoded(video, frames, true, &mut output));
            if let Err(error) = result {
                self.shared.stats().error = Some(error);
            }
        }
        if let (Some(audio), Some(_)) = (&mut audio, &video) {
            match audio.encoder.finish() {
                Ok((packets, value)) => {
                    for data in packets {
                        if let Err(error) = self.write_audio(audio, data, &mut output) {
                            self.shared.stats().error = Some(error);
                            break;
                        }
                    }
                    gapless = Some(value);
                }
                Err(error) => self
                    .shared
                    .stats()
                    .warnings
                    .push(format!("AAC flush failed: {error}")),
            }
        }
        let stats = self.shared.stats().clone();
        let Some(video) = video else {
            drop(output);
            let _ = std::fs::remove_file(&self.path);
            return Err(stats
                .error
                .map_or(RecordError::NoFrames, RecordError::NoEncoder));
        };
        let Output::Writing(writer) = output else {
            drop(output);
            let _ = std::fs::remove_file(&self.path);
            return Err(RecordError::NoFrames);
        };
        let has_audio = writer.tracks().len() > 1;
        let written = writer.finish()?;
        let gapless: Vec<_> = gapless
            .filter(|_| has_audio)
            .map(|g| (1, g))
            .into_iter()
            .collect();
        let duration_sec = video.clock.slot_sec(video.written_slots);
        let cover = match poster::poster_jpeg(&self.path, cover_sec(duration_sec), COVER_EDGE) {
            Ok(data) => Some(CoverArt {
                format: CoverArtFormat::Jpeg,
                data,
            }),
            Err(error) => {
                let warning = format!("finalizing without a thumbnail: {error}");
                log(&warning);
                self.shared.stats().warnings.push(warning);
                None
            }
        };
        if let Err(error) = fmp4::finalize(&self.path, &written, &gapless, cover) {
            // The fragmented file is still complete and playable.
            let warning = format!("kept the fragmented file: finalizing failed: {error}");
            log(&warning);
            self.shared.stats().warnings.push(warning);
        }
        let (width, height) = video.encoder.dimensions();
        Ok(Recorded {
            filename: self.filename.clone(),
            dimensions: (width, height),
            fps: self.fps,
            duration_sec,
            codec: video.encoder.codec_name(),
            has_audio,
            zero: video.clock.zero().unwrap_or_default(),
            stats: self.shared.stats().clone(),
        })
    }
}
