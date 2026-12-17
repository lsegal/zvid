//! Encoding input-bus audio against the video's file time zero.

use zvidlib::{EncodedSample, SampleDependency};

use super::{Audio, Output, Video, Worker};
use crate::clock::HostTime;
use crate::record::AudioBlock;
use crate::record::encoder::AAC_FRAME;

impl Worker {
    pub(super) fn on_audio(
        &self,
        block: AudioBlock,
        video: &Video,
        audio: &mut Audio,
        output: &mut Output,
    ) -> Result<(), String> {
        let zero = video.clock.zero().expect("set by the first frame");
        self.encode_audio(block, zero, audio, output)
    }

    pub(super) fn encode_audio(
        &self,
        block: AudioBlock,
        zero: HostTime,
        audio: &mut Audio,
        output: &mut Output,
    ) -> Result<(), String> {
        let channels = usize::from(audio.format.channels);
        let frames = block.samples.len() / channels;
        let placement = audio.clock.place(zero, block.host_time, frames);
        {
            let mut stats = self.shared.stats();
            stats.audio_frames_inserted += placement.silence;
            stats.audio_frames_skipped += placement.skip as u64;
        }
        let mut pcm = vec![0.0; placement.silence as usize * channels];
        pcm.extend_from_slice(&block.samples[placement.skip * channels..frames * channels]);
        let packets = audio.encoder.encode(&pcm)?;
        for data in packets {
            self.write_audio(audio, data, output)?;
        }
        Ok(())
    }

    pub(super) fn write_audio(
        &self,
        audio: &mut Audio,
        data: Vec<u8>,
        output: &mut Output,
    ) -> Result<(), String> {
        let dts = (audio.packets * u64::from(AAC_FRAME)) as i64;
        audio.packets += 1;
        let sample = EncodedSample {
            data,
            dts,
            pts: dts,
            duration: AAC_FRAME,
            is_sync: true,
            dependency: SampleDependency::INDEPENDENT,
        };
        self.write(1, sample, None, output)
    }
}
