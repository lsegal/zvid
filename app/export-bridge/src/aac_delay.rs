//! The AAC encoder delay: the frames an encoder puts ahead of its input.
//!
//! An MP4 trims that delay through its audio edit list, but `WebCodecs`
//! encoders don't always report it. Chrome's starts its first chunk at
//! timestamp zero, with AudioToolbox's 2112 frames of delay inside it, so
//! the export measures the delay instead: it encodes a short noise burst,
//! decodes it, and finds where the burst lands. None of this needs a
//! browser, so it is tested natively.
use std::ops::Range;
use zvidlib::AudioGapless;

/// The probe's length in frames.
pub const PROBE_FRAMES: usize = 8192;
/// Where the probe's noise burst sits; the rest is silence.
const BURST: Range<usize> = 2048..4096;
/// The longest delay looked for, in frames. AAC encoders delay by one or
/// two frames of 1024: 1024 for most, 2048 for FDK and 2112 for
/// AudioToolbox.
const MAX_DELAY: usize = 4096;

/// The probe signal, one channel: silence around a burst of deterministic
/// white noise, whose sharp autocorrelation pins down the delay.
pub fn probe_signal() -> Vec<f32> {
    let mut seed = 0x2545_f491_u32;
    (0..PROBE_FRAMES)
        .map(|index| {
            if !BURST.contains(&index) {
                return 0.0;
            }
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            (f64::from(seed) / f64::from(u32::MAX) - 0.5) as f32
        })
        .collect()
}

/// The encoder delay in frames: the lag at which `decoded`, the probe after
/// an encode and decode, best matches `probe`. `None` when nothing matches,
/// as when the round trip lost the burst.
pub fn measure_delay(probe: &[f32], decoded: &[f32]) -> Option<u32> {
    let burst = probe.get(BURST)?;
    let energy: f64 = burst.iter().map(|value| f64::from(*value).powi(2)).sum();
    let (delay, correlation) = (0..=MAX_DELAY)
        .map(|lag| {
            let correlation: f64 = burst
                .iter()
                .zip(decoded.iter().skip(BURST.start + lag))
                .map(|(probe, decoded)| f64::from(*probe) * f64::from(*decoded))
                .sum();
            (lag, correlation)
        })
        .max_by(|a, b| a.1.total_cmp(&b.1))?;
    // A lossy round trip keeps most of the burst's energy where it lands.
    (energy > 0.0 && correlation > energy / 4.0).then_some(delay as u32)
}

/// The gapless trim of an AAC track of `encoded_frames` holding
/// `input_frames` of input. `reported_priming` is the delay the encoder gave
/// through a negative first timestamp; when it gave none, `measured` is the
/// delay `measure_delay` found. What isn't priming or input is padding.
pub fn gapless(
    reported_priming: u32,
    measured: Option<u32>,
    encoded_frames: u64,
    input_frames: u64,
) -> AudioGapless {
    let extra = encoded_frames.saturating_sub(input_frames);
    let priming = if reported_priming > 0 {
        reported_priming
    } else {
        measured.unwrap_or(0)
    };
    let priming = u64::from(priming).min(extra);
    AudioGapless {
        priming: priming as u32,
        padding: (extra - priming) as u32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The probe as a lossy encode and decode returns it: `delay` frames
    /// late, quieter, with a little noise.
    fn round_trip(delay: usize) -> Vec<f32> {
        let probe = probe_signal();
        let mut decoded = vec![0.0; delay];
        decoded.extend(probe.iter().enumerate().map(|(index, value)| {
            let hiss = if index % 2 == 0 { 0.01 } else { -0.01 };
            value * 0.8 + hiss
        }));
        decoded.resize(PROBE_FRAMES + 3072, 0.0);
        decoded
    }

    #[test]
    fn probe_is_silent_around_its_burst() {
        let probe = probe_signal();
        assert_eq!(probe.len(), PROBE_FRAMES);
        assert!(probe[..BURST.start].iter().all(|value| *value == 0.0));
        assert!(probe[BURST.end..].iter().all(|value| *value == 0.0));
        assert!(probe[BURST].iter().all(|value| value.abs() <= 0.5));
        assert!(probe[BURST].iter().any(|value| value.abs() > 0.4));
    }

    #[test]
    fn measures_the_delay_of_common_aac_encoders() {
        let probe = probe_signal();
        for delay in [0, 1024, 2048, 2112] {
            assert_eq!(
                measure_delay(&probe, &round_trip(delay)),
                Some(delay as u32)
            );
        }
    }

    #[test]
    fn finds_no_delay_when_the_burst_is_lost() {
        let probe = probe_signal();
        assert_eq!(measure_delay(&probe, &vec![0.0; PROBE_FRAMES + 3072]), None);
        assert_eq!(measure_delay(&probe, &[]), None);
    }

    #[test]
    fn measured_delay_primes_an_encoder_that_reports_none() {
        // Chrome's AudioToolbox encoder: a second at 48 kHz comes back as 50
        // frames of 1024 from timestamp zero.
        let trim = gapless(0, Some(2112), 51_200, 48_000);
        assert_eq!((trim.priming, trim.padding), (2112, 1088));
    }

    #[test]
    fn reported_priming_wins_over_the_measurement() {
        let trim = gapless(1024, Some(2112), 49_152, 48_000);
        assert_eq!((trim.priming, trim.padding), (1024, 128));
    }

    #[test]
    fn priming_never_exceeds_the_extra_frames() {
        let trim = gapless(0, Some(2112), 49_152, 48_000);
        assert_eq!((trim.priming, trim.padding), (1152, 0));
        let trim = gapless(0, None, 49_152, 48_000);
        assert_eq!((trim.priming, trim.padding), (0, 1152));
    }
}
