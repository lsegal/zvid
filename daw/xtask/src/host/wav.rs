//! The deterministic test signal and the WAV files carrying it through the
//! host.

/// Test signal: 48 kHz stereo, 96 × 1024 frames (about 2 s), so every tested
/// block size divides it and the host writes back exactly as many frames.
pub(super) const SAMPLE_RATE: u32 = 48_000;
pub(super) const CHANNELS: usize = 2;
pub(super) const FRAMES: usize = 96 * 1024;

/// The deterministic test signal, interleaved stereo: a different tone in
/// each channel, low-level pseudo-random noise so that no two samples
/// repeat, and full-scale impulses at offsets no block size lines up with.
pub(super) fn test_signal() -> Vec<f32> {
    let mut noise: u32 = 0x2545_f491;
    let mut signal = Vec::with_capacity(FRAMES * CHANNELS);
    for frame in 0..FRAMES {
        let t = frame as f64 / f64::from(SAMPLE_RATE);
        for (channel, hz) in [440.0, 1_000.0].into_iter().enumerate() {
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let dither = (f64::from(noise) / f64::from(u32::MAX) - 0.5) * 0.01;
            let impulse = (frame + channel * 331) % 997 == 0;
            let sample = if impulse {
                if channel == 0 { 1.0 } else { -1.0 }
            } else {
                0.25 * (std::f64::consts::TAU * hz * t).sin() + dither
            };
            signal.push(sample as f32);
        }
    }
    signal
}

/// Checks `rendered` matches `expected` sample for sample, naming the first
/// difference.
pub(super) fn compare_signals(expected: &[f32], rendered: &[f32]) -> Result<(), String> {
    if rendered.len() != expected.len() {
        return Err(format!(
            "rendered {} frames, expected {}",
            rendered.len() / CHANNELS,
            expected.len() / CHANNELS
        ));
    }
    match expected
        .iter()
        .zip(rendered)
        .position(|(a, b)| a.to_bits() != b.to_bits())
    {
        None => Ok(()),
        Some(index) => Err(format!(
            "frame {} channel {} is {}, expected {}",
            index / CHANNELS,
            index % CHANNELS,
            rendered[index],
            expected[index]
        )),
    }
}

/// A 32-bit float WAV file of the interleaved stereo `samples`.
pub(super) fn write_wav(samples: &[f32]) -> Vec<u8> {
    let data_len = (samples.len() * 4) as u32;
    let block_align = (CHANNELS * 4) as u16;
    let mut wav = Vec::with_capacity(44 + data_len as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&3u16.to_le_bytes()); // WAVE_FORMAT_IEEE_FLOAT
    wav.extend_from_slice(&(CHANNELS as u16).to_le_bytes());
    wav.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    wav.extend_from_slice(&(SAMPLE_RATE * u32::from(block_align)).to_le_bytes());
    wav.extend_from_slice(&block_align.to_le_bytes());
    wav.extend_from_slice(&32u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    for sample in samples {
        wav.extend_from_slice(&sample.to_le_bytes());
    }
    wav
}

/// The interleaved samples of a 48 kHz stereo 32-bit float WAV file, plain
/// or `WAVE_FORMAT_EXTENSIBLE`.
pub(super) fn read_wav(wav: &[u8]) -> Result<Vec<f32>, String> {
    if wav.len() < 12 || &wav[..4] != b"RIFF" || &wav[8..12] != b"WAVE" {
        return Err("the output is not a WAV file".into());
    }
    let u16_at = |bytes: &[u8], at: usize| u16::from_le_bytes([bytes[at], bytes[at + 1]]);
    let mut format = None;
    let mut rest = &wav[12..];
    while rest.len() >= 8 {
        let id = &rest[..4];
        let len = u32::from_le_bytes(rest[4..8].try_into().unwrap()) as usize;
        let body = rest.get(8..8 + len).ok_or("the output WAV is truncated")?;
        match id {
            b"fmt " if len >= 16 => {
                let mut tag = u16_at(body, 0);
                if tag == 0xFFFE && len >= 26 {
                    // WAVE_FORMAT_EXTENSIBLE: the tag opens the subformat GUID.
                    tag = u16_at(body, 24);
                }
                let channels = usize::from(u16_at(body, 2));
                let rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
                let bits = u16_at(body, 14);
                format = Some((tag, channels, rate, bits));
            }
            b"data" => {
                let Some((tag, channels, rate, bits)) = format else {
                    return Err("the output WAV has no fmt chunk before its data".into());
                };
                if (tag, channels, rate, bits) != (3, CHANNELS, SAMPLE_RATE, 32) {
                    return Err(format!(
                        "the output WAV is format {tag}, {channels} channels, {rate} Hz, \
                         {bits} bits; expected 32-bit float stereo at {SAMPLE_RATE} Hz"
                    ));
                }
                return Ok(body
                    .chunks_exact(4)
                    .map(|sample| f32::from_le_bytes(sample.try_into().unwrap()))
                    .collect());
            }
            _ => {}
        }
        // Chunks are padded to an even length.
        rest = rest.get(8 + len + (len & 1)..).unwrap_or_default();
    }
    Err("the output WAV has no data chunk".into())
}
#[cfg(test)]
mod tests {
    use super::super::BLOCK_SIZES;
    use super::*;

    #[test]
    fn test_signal_fits_every_block_size_and_never_repeats_a_frame() {
        let signal = test_signal();
        assert_eq!(signal, test_signal(), "the signal is deterministic");
        assert_eq!(signal.len(), FRAMES * CHANNELS);
        for block in BLOCK_SIZES {
            assert_eq!(FRAMES % *block as usize, 0);
        }
        assert!(signal.iter().all(|sample| sample.abs() <= 1.0));
        // A host that repeats or drops a block, or swaps the channels, can't
        // produce the same samples.
        let frames: Vec<&[f32]> = signal.chunks(CHANNELS).collect();
        assert!(frames.windows(2).all(|pair| pair[0] != pair[1]));
        assert!(frames.iter().any(|frame| frame[0] != frame[1]));
    }

    #[test]
    fn round_trips_wav_files() {
        let signal = test_signal();
        let wav = write_wav(&signal);
        assert_eq!(read_wav(&wav).unwrap(), signal);
        assert_eq!(compare_signals(&signal, &read_wav(&wav).unwrap()), Ok(()));

        // JUCE writes a WAVE_FORMAT_EXTENSIBLE header and extra chunks.
        let mut extensible = wav[..12].to_vec();
        extensible.extend_from_slice(b"JUNK\x03\x00\x00\x00abc\x00");
        extensible.extend_from_slice(b"fmt \x28\x00\x00\x00");
        extensible.extend_from_slice(&0xFFFEu16.to_le_bytes());
        extensible.extend_from_slice(&wav[22..36]);
        extensible.extend_from_slice(&[22, 0, 32, 0, 3, 0, 0, 0]);
        extensible.extend_from_slice(&3u16.to_le_bytes());
        extensible.extend_from_slice(&[0; 14]);
        extensible.extend_from_slice(&wav[36..]);
        assert_eq!(read_wav(&extensible).unwrap(), signal);

        let mut pcm = wav.clone();
        pcm[20] = 1;
        assert!(read_wav(&pcm).unwrap_err().contains("format 1"));
        assert!(read_wav(b"not a wav").is_err());
    }

    #[test]
    fn names_the_first_differing_sample() {
        let signal = test_signal();
        let mut shifted = signal.clone();
        shifted.rotate_right(CHANNELS);
        let error = compare_signals(&signal, &shifted).unwrap_err();
        assert!(error.starts_with("frame 0 channel 0"), "{error}");
        assert!(compare_signals(&signal, &signal[CHANNELS..]).is_err());
    }
}
