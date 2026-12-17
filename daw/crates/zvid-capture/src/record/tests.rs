use std::sync::Arc;
use std::time::{Duration, Instant};

use zvid_daw_core::{LocalTime, RecordRoot};
use zvidlib::io::MemorySource;
use zvidlib::{EncoderConfig, Mp4Demuxer, Mp4DemuxerOptions, TrackKind};

use std::collections::VecDeque;

use super::encoder::AudioStream;
use super::fmp4::tests::tempdir;
use super::worker::{cover_sec, take_slot};
use super::*;
use crate::frame::{ColorInfo, PixelFormat, Rotation};
use crate::preview::Converter;

mod audio;
mod cover;
mod encoding;
mod files;
mod orientation;

const AT: LocalTime = LocalTime {
    month: 6,
    day: 24,
    hour: 18,
    minute: 47,
    second: 30,
};

/// The codec configuration zvidlib's HEVC encoder declares for a size.
pub(crate) fn hevc_config(width: u32, height: u32, fps: u32) -> EncoderConfig {
    use zvidlib::*;
    let limits = Limits::default();
    let config = VideoEncoderConfig {
        codec: Codec::Hevc,
        profile: CodecProfile::HevcMain,
        coded_dimensions: VideoDimensions::new(width, height, &limits).unwrap(),
        input_format: zvidlib::PixelFormat::Rgba8,
        color_range: ColorRange::Limited,
        hardware: HardwarePreference::Avoid,
        timescale: fps,
        frame_duration: 1,
        configuration: vec![30],
    };
    native_hevc_video_encoder_factory()
        .create(&config, &limits)
        .unwrap()
        .config()
        .clone()
}

/// A moving gradient; `index` shifts it so frames differ.
fn frame(width: u32, height: u32, index: u64, pts_ms: f64) -> Arc<Frame> {
    let (w, h) = (width as usize, height as usize);
    let mut data = Vec::with_capacity(Frame::nv12_len(width, height));
    for y in 0..h {
        for x in 0..w {
            data.push(((x + y + index as usize * 3) % 200 + 20) as u8);
        }
    }
    for y in 0..h / 2 {
        for x in 0..w / 2 {
            data.extend_from_slice(&[
                (100 + (x + index as usize) % 50) as u8,
                (120 + y % 40) as u8,
            ]);
        }
    }
    Arc::new(Frame {
        width,
        height,
        format: PixelFormat::Nv12,
        color: ColorInfo::for_height(height),
        rotation: Rotation::None,
        pts: host_ms(pts_ms),
        sequence: index,
        data,
    })
}

fn host_ms(ms: f64) -> HostTime {
    HostTime::from_nanos((10_000_000_000 + (ms * 1e6).round() as i64) as u64)
}

fn config(
    root: &RecordRoot,
    audio: Option<AudioFormat>,
    choice: VideoEncoderChoice,
) -> RecordConfig {
    RecordConfig {
        root: root.clone(),
        counter: 1,
        armed_at: AT,
        fps: Rational::new(30, 1),
        audio,
        video_encoder: choice,
        max_size: FormatPreference::default(),
    }
}

fn root() -> RecordRoot {
    let documents = tempdir();
    RecordRoot::resolve_with(None, Some(&documents)).unwrap()
}

/// Queues a frame, waiting for room rather than dropping it.
fn push(recorder: &Recorder, frame: Arc<Frame>) {
    let deadline = Instant::now() + Duration::from_secs(60);
    while !recorder.push_frame(Arc::clone(&frame)) {
        assert!(Instant::now() < deadline, "the encoder stalled");
        std::thread::sleep(Duration::from_millis(1));
    }
}

fn demux(path: &Path) -> (Mp4Demuxer, MemorySource) {
    let source = MemorySource::new(std::fs::read(path).unwrap());
    let movie = block_on(Mp4Demuxer::open(&source, Mp4DemuxerOptions::default())).unwrap();
    (movie, source)
}

/// Width and height from a baseline JPEG's frame header.
fn jpeg_size(jpeg: &[u8]) -> Option<(u16, u16)> {
    let at = jpeg.windows(2).position(|pair| pair == [0xff, 0xc0])?;
    let field = |offset: usize| u16::from_be_bytes([jpeg[at + offset], jpeg[at + offset + 1]]);
    Some((field(7), field(5)))
}
