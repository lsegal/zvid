//! Video encoders, scaling, grid slots and color conversion.

use super::*;

#[test]
fn scales_frames_above_the_size_limit_down_to_fit() {
    // A camera that only offers modes above the limit: 128x96 frames, dark
    // on the left and bright on the right, recorded with a 64x48 limit that
    // stands in for 1080p.
    let (width, height) = (128u32, 96u32);
    let mut data = vec![128; Frame::nv12_len(width, height)];
    for row in data[..(width * height) as usize].chunks_mut(width as usize) {
        row[..64].fill(16);
        row[64..].fill(235);
    }
    let max_size = FormatPreference {
        max_long_edge: 64,
        max_short_edge: 48,
        ..FormatPreference::default()
    };
    for (choice, codec) in [
        (VideoEncoderChoice::Software, "hevc"),
        (VideoEncoderChoice::Av1, "av1"),
    ] {
        let root = root();
        let recorder = Recorder::start(RecordConfig {
            max_size,
            ..config(&root, None, choice)
        })
        .unwrap();
        for index in 0..10 {
            push(
                &recorder,
                Arc::new(Frame {
                    width,
                    height,
                    format: PixelFormat::Nv12,
                    color: ColorInfo::for_height(height),
                    rotation: Rotation::None,
                    pts: host_ms(index as f64 * 1000.0 / 30.0),
                    sequence: index,
                    data: data.clone(),
                }),
            );
        }
        let recorded = recorder.stop().unwrap();
        assert_eq!(recorded.codec, codec);
        assert_eq!(recorded.dimensions, (64, 48), "{codec}");
        assert_eq!(recorded.stats.frames_written, 10);

        // The whole picture is kept, not cropped: dark left, bright right.
        let path = root.path_of(&recorded.filename);
        let (w, h, rgb) = poster::poster_rgb(&path, 0.1, 64).unwrap();
        assert_eq!((w, h), (64, 48));
        let luma = |x: u32, y: u32| rgb[((y * w + x) * 3) as usize];
        for y in [4, 24, 44] {
            assert!(luma(4, y) < 40, "{codec} left at y={y} is {}", luma(4, y));
            assert!(
                luma(60, y) > 215,
                "{codec} right at y={y} is {}",
                luma(60, y)
            );
        }
    }
}

#[test]
fn records_with_the_platform_encoder_when_available() {
    // A small 3 s clip keeps this fast when a machine only has a software
    // encoder (CI runners have no GPU); the size is 16-aligned so every
    // encoder takes it as is.
    let (width, height) = (576, 320);
    let fps = Rational::new(30, 1);
    let (encoder, skipped) = encoder::open_video(
        width,
        height,
        fps,
        VideoEncoderChoice::Auto,
        FormatPreference::default(),
    )
    .unwrap();
    let info = encoder.info();
    eprintln!("zvidlib chose {info}");
    // VideoToolbox is always there on macOS.
    assert!(
        !cfg!(target_os = "macos") || info.hardware,
        "VideoToolbox failed: {skipped:?}"
    );
    let hardware = info.hardware;
    drop(encoder);
    let root = root();
    let recorder = Recorder::start(config(&root, None, VideoEncoderChoice::Auto)).unwrap();
    let started = Instant::now();
    for index in 0..90 {
        push(
            &recorder,
            frame(width, height, index, index as f64 * 1000.0 / 30.0),
        );
    }
    let encoded = started.elapsed();
    let recorded = recorder.stop().unwrap();
    assert_eq!(recorded.dimensions, (width, height));
    assert_eq!(recorded.stats.video_encoder, Some(info));
    assert_eq!(recorded.stats.frames_written, 90);
    // Three seconds of video must encode in well under three seconds.
    assert!(
        !hardware || encoded < Duration::from_secs(2),
        "90 frames took {encoded:?}; not real time"
    );

    let path = root.path_of(&recorded.filename);
    let (movie, _) = demux(&path);
    let video = &movie.tracks[0];
    assert_eq!(
        video.dimensions.map(|d| (d.width, d.height)),
        Some((width, height))
    );
    assert_eq!(video.samples.len(), 90);
    assert!(video.samples[0].is_sync);
    assert!(
        video.samples.iter().filter(|s| s.is_sync).count() >= 3,
        "a keyframe each second"
    );
    let jpeg = poster_jpeg(&path, 2.0, 320).unwrap();
    assert_eq!(&jpeg[..2], &[0xff, 0xd8]);

    // AVFoundation (what QuickTime plays with) must decode the file too:
    // Quick Look renders a thumbnail from a decoded frame.
    #[cfg(target_os = "macos")]
    {
        let out = tempdir();
        let status = std::process::Command::new("qlmanage")
            .args(["-t", "-s", "320", "-o"])
            .arg(&out)
            .arg(&path)
            .stdout(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success());
        let thumbnails = std::fs::read_dir(&out).unwrap().count();
        assert_eq!(thumbnails, 1, "Quick Look could not render the recording");
    }
}

#[test]
fn maps_encoder_output_to_grid_slots_and_counts_drops() {
    // Frames 0-3 were submitted for slots 0, 1, 3 and 4.
    let mut in_flight: VecDeque<_> = [(0, 0), (1, 1), (2, 3), (3, 4)].into();
    assert_eq!(take_slot(&mut in_flight, 0), Ok((0, 0)));
    // The encoder dropped frame 1.
    assert_eq!(take_slot(&mut in_flight, 2), Ok((3, 1)));
    assert!(take_slot(&mut in_flight, 2).is_err(), "already returned");
    assert_eq!(in_flight, [(3, 4)]);
    assert_eq!(take_slot(&mut in_flight, 3), Ok((4, 0)));
    assert!(in_flight.is_empty());
}

#[test]
fn converts_nv12_to_rgba_and_bgra_with_the_frames_color() {
    let source = frame(64, 48, 0, 0.0);
    let convert = Converter::new(source.color.bt709, source.color.full_range);
    let rgba = encoder::to_rgb32(&source, 2, 4, 60, 40, false);
    let bgra = encoder::to_rgb32(&source, 2, 4, 60, 40, true);
    assert_eq!(rgba.len(), 60 * 40 * 4);
    for (x, y) in [(0, 0), (1, 0), (59, 39), (30, 17)] {
        let (sx, sy) = (x + 2, y + 4);
        let c = (sy / 2) * 64 + (sx & !1);
        let expected = convert.rgb(
            u32::from(source.luma()[sy * 64 + sx]),
            u32::from(source.chroma()[c]),
            u32::from(source.chroma()[c + 1]),
        );
        let at = (y * 60 + x) * 4;
        // Fixed point rounds to within one of the float conversion.
        for channel in 0..3 {
            let (value, want) = (rgba[at + channel], expected[channel]);
            assert!(
                value.abs_diff(want) <= 1,
                "pixel {x},{y}: {value} vs {want}"
            );
            assert_eq!(bgra[at + 2 - channel], value);
        }
        assert_eq!((rgba[at + 3], bgra[at + 3]), (255, 255));
    }
}
