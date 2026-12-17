//! The input-bus tap, as it feeds the capture file.

use zvid_capture::record::AudioFormat;

use super::{AudioIn, CaptureBackend, lock, log, map};

impl CaptureBackend {
    /// Moves tapped audio into the capture file, or discards it while not
    /// armed. With `stop`, this is the capture's last audio.
    pub(super) fn pump_audio(&self, stop: bool) {
        let mut audio = lock(&self.audio);
        let AudioIn {
            tap: Some(tap),
            format,
            mismatched,
        } = &mut *audio
        else {
            return;
        };
        let recorder = lock(&self.recorder);
        for block in tap.drain() {
            let (Some(format), Some(file)) = (*format, recorder.as_ref()) else {
                continue;
            };
            if map::audio_format(block.sample_rate) != format {
                if !*mismatched {
                    *mismatched = true;
                    log(&format!(
                        "the input bus changed to {} Hz mid-capture; its audio is dropped \
                         until the next capture",
                        block.sample_rate
                    ));
                }
                continue;
            }
            file.push_audio(map::audio_block(block));
        }
        if stop {
            *format = None;
        }
    }

    /// The audio format for a capture starting now: the bus's current
    /// sample rate, or `None` without a tap or before any audio. Audio
    /// tapped before now is discarded.
    pub(super) fn arm_audio(&self) -> Option<AudioFormat> {
        let mut audio = lock(&self.audio);
        let tap = audio.tap.as_mut()?;
        tap.drain().for_each(drop);
        tap.sample_rate().map(map::audio_format)
    }
}
