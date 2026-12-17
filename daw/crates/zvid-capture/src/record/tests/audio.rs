//! AAC audio recorded in sync with the video.

use super::*;

#[test]
fn records_aac_audio_in_sync_with_video() {
    records_a_click_in_sync(48_000);
}

#[test]
fn records_aac_audio_in_sync_with_video_at_96_khz() {
    records_a_click_in_sync(96_000);
}

#[test]
fn records_aac_audio_in_sync_with_video_at_88_2_khz() {
    records_a_click_in_sync(88_200);
}

/// Records a click heard 1 s after the first frame from `sample_rate` input
/// and checks it plays back 1 s into the file.
fn records_a_click_in_sync(sample_rate: u32) {
    let root = root();
    let format = AudioFormat {
        sample_rate,
        channels: 2,
    };
    // The rate the encoder writes, which may differ from the input's.
    let rate = match AudioStream::open(format.sample_rate, format.channels) {
        Ok(stream) => stream.sample_rate(),
        Err(error) => {
            // Input is resampled for the encoder, so every rate works where
            // 48 kHz does.
            assert!(
                AudioStream::open(48_000, 2).is_err(),
                "no AAC encoder for {sample_rate} Hz: {error}"
            );
            eprintln!("no AAC encoder on this machine ({error}); skipping");
            return;
        }
    };
    #[cfg(windows)]
    assert!(matches!(rate, 44_100 | 48_000), "encodes at {rate} Hz");
    let recorder =
        Recorder::start(config(&root, Some(format), VideoEncoderChoice::Software)).unwrap();
    // 10 ms blocks from 100 ms before the first frame to 2.1 s after it,
    // silent except for a 2 ms click heard exactly 1 s after the first frame.
    let block = sample_rate as usize / 100;
    for index in 0..220 {
        let start_ms = index as f64 * 10.0 - 100.0;
        let mut samples = vec![0.0; block * 2];
        if index == 110 {
            samples[..block / 5 * 2].fill(0.8);
        }
        if index == 10 {
            for frame_index in 0..60 {
                push(
                    &recorder,
                    frame(64, 48, frame_index, frame_index as f64 * 1000.0 / 30.0),
                );
            }
        }
        // This feeds audio faster than real time, so wait for room.
        let block = AudioBlock {
            host_time: Some(host_ms(start_ms)),
            samples,
        };
        while !recorder.push_audio(block.clone()) {
            std::thread::sleep(Duration::from_millis(1));
        }
    }
    let recorded = recorder.stop().unwrap();
    assert!(recorded.has_audio);
    assert_eq!(recorded.stats.audio_frames_inserted, 0);
    // The 100 ms before the first frame is cut.
    assert_eq!(
        recorded.stats.audio_frames_skipped,
        u64::from(sample_rate / 10)
    );

    let (movie, source) = demux(&root.path_of(&recorded.filename));
    assert_eq!(movie.tracks.len(), 2);
    let track = &movie.tracks[1];
    assert_eq!(track.kind, TrackKind::Audio);
    assert_eq!(track.sample_rate, Some(rate));
    let limits = zvidlib::Limits::default();
    let timing = track.audio_timing(movie.movie_timescale).unwrap();
    let packets = block_on(track.to_encoded_audio_samples(&source, &limits)).unwrap();
    let decoder = zvidlib::NativeAacDecoder::new(&track.aac_config().unwrap(), limits).unwrap();
    let mut reader =
        zvidlib::AacSampleReader::new(decoder, packets, rate, 2, timing, 2, limits).unwrap();
    // 2.1 s of audio from file time zero; the edit list rounds to 1 ms.
    let length = reader.presentation_length();
    let expected = u64::from(rate) * 21 / 10;
    assert!(
        length.abs_diff(expected) <= u64::from(rate / 1000),
        "{length} frames"
    );
    let pcm = reader
        .get_range(
            zvidlib::SampleRange::new(0, length).unwrap(),
            &zvidlib::CancellationToken::new(),
        )
        .unwrap()
        .samples;
    // The click lands at file time 1 s, give or take the codec's ringing.
    let click = pcm
        .chunks(2)
        .position(|frame| frame[0].abs() > 0.3)
        .unwrap();
    assert!(
        click.abs_diff(rate as usize) <= 16,
        "click at frame {click}"
    );
}
