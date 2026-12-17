//! Naming, collisions, empty takes and crash safety.

use super::*;

#[test]
fn records_a_playable_mp4_named_by_the_core_generator() {
    let root = root();
    let recorder = Recorder::start(config(&root, None, VideoEncoderChoice::Software)).unwrap();
    assert_eq!(recorder.filename(), "video-01-6-24-18-47-30-0.mp4");
    assert!(
        recorder.path().starts_with(&root.dir),
        "directories are created"
    );
    let frame_ms = 1000.0 / 30.0;
    let mut times: Vec<f64> = (0..40).map(|index| index as f64 * frame_ms + 2.0).collect();
    // A late frame, a duplicate for one slot, and a skipped slot.
    times[10] += 12.0;
    times.insert(20, times[19] + 3.0);
    times.remove(30);
    for (index, &ms) in times.iter().enumerate() {
        push(&recorder, frame(64, 48, index as u64, ms));
    }
    let recorded = recorder.stop().unwrap();

    assert_eq!(recorded.filename, "video-01-6-24-18-47-30-0.mp4");
    assert_eq!(recorded.dimensions, (64, 48));
    assert_eq!(recorded.fps, Rational::new(30, 1));
    assert_eq!(recorded.codec, "hevc");
    assert!(!recorded.has_audio);
    assert_eq!(recorded.zero, host_ms(2.0));
    assert_eq!(recorded.stats.frames_written, 39);
    assert_eq!(recorded.stats.frames_skipped, 1);
    assert_eq!(
        recorded.stats.video_encoder,
        Some(EncoderInfo {
            codec: "hevc",
            backend: "zvidlib".to_string(),
            hardware: false,
        })
    );
    assert!((recorded.duration_sec - 40.0 / 30.0).abs() < 1e-9);
    let clock = recorded.stats.frame_clock.unwrap();
    assert_eq!(clock.host_time, host_ms(times[times.len() - 1]));
    assert!((clock.file_sec - 39.0 / 30.0).abs() < 1e-9);

    let path = root.path_of(&recorded.filename);
    let (movie, _) = demux(&path);
    assert_eq!(movie.tracks.len(), 1);
    let video = &movie.tracks[0];
    assert_eq!(video.kind, TrackKind::Video);
    assert_eq!(video.timescale, 30);
    assert_eq!(video.samples.len(), 39);
    // Constant frame rate: every sample sits on the grid, and the skipped
    // slot is covered by the frame before it.
    assert_eq!(video.samples[28].dts, 28);
    assert_eq!(video.samples[28].duration, 2);
    assert_eq!(video.samples[29].dts, 30);
    assert_eq!(video.duration, 40);

    let jpeg = poster_jpeg(&path, 0.5, 32).unwrap();
    assert_eq!(&jpeg[..2], &[0xff, 0xd8]);
}

#[test]
fn counts_collisions_and_never_overwrites() {
    let root = root();
    std::fs::create_dir_all(&root.dir).unwrap();
    std::fs::write(root.path_of("video-01-6-24-18-47-30-0.mp4"), b"keep").unwrap();
    let first = Recorder::start(config(&root, None, VideoEncoderChoice::Software)).unwrap();
    let second = Recorder::start(config(&root, None, VideoEncoderChoice::Software)).unwrap();
    assert_eq!(first.filename(), "video-01-6-24-18-47-30-1.mp4");
    assert_eq!(second.filename(), "video-01-6-24-18-47-30-2.mp4");
    assert_eq!(
        std::fs::read(root.path_of("video-01-6-24-18-47-30-0.mp4")).unwrap(),
        b"keep"
    );
}

#[test]
fn removes_the_file_when_no_frame_arrives() {
    let root = root();
    let recorder = Recorder::start(config(&root, None, VideoEncoderChoice::Software)).unwrap();
    let path = recorder.path().to_path_buf();
    assert!(path.exists());
    assert!(matches!(recorder.stop(), Err(RecordError::NoFrames)));
    assert!(!path.exists());
}

#[test]
fn leaves_a_playable_file_if_the_host_dies_mid_capture() {
    let root = root();
    let recorder = Recorder::start(config(&root, None, VideoEncoderChoice::Software)).unwrap();
    let path = recorder.path().to_path_buf();
    for index in 0..75 {
        push(
            &recorder,
            frame(64, 48, index, index as f64 * 1000.0 / 30.0),
        );
    }
    let deadline = Instant::now() + Duration::from_secs(60);
    while recorder.stats().frames_written < 74 {
        assert!(Instant::now() < deadline, "the encoder stalled");
        std::thread::sleep(Duration::from_millis(5));
    }
    // Simulate a crash: the recorder never finalizes.
    std::mem::forget(recorder);
    let (movie, source) = demux(&path);
    // The cover is only added on finalize.
    assert_eq!(movie.cover_art, None);
    let video = &movie.tracks[0];
    // Two whole one-second fragments made it to disk.
    assert_eq!(video.samples.len(), 60);
    let mut data = vec![0; video.samples[59].size as usize];
    block_on(video.read_sample_into(&source, 59, &mut data)).unwrap();
    assert_eq!(
        poster_jpeg(&path, 1.9, 16)
            .map(|jpeg| jpeg[..2].to_vec())
            .unwrap(),
        [0xff, 0xd8]
    );
}
