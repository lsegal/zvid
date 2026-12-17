//! Video and audio encoding, all through zvidlib.
//!
//! Video: zvidlib's HEVC factory with [`HardwarePreference::Prefer`], which
//! picks the platform's hardware encoder (VideoToolbox on macOS; NVENC,
//! Quick Sync or AMF through Media Foundation on Windows) and falls back to
//! a software one itself. When nothing takes the camera's size, zvidlib's
//! native HEVC encoder at a size divisible by 16, then its native AV1
//! encoder, are the last resort. Those are far slower than real time at
//! camera resolutions, so the recorder drops what they can't keep up with.
//!
//! Frames bigger than the recording's size limit (1080p), from a camera
//! that only offers bigger modes, are scaled down to fit with zvidlib's CPU
//! frame transfer before encoding.
//!
//! Audio: AAC-LC through zvidlib's platform AAC encoder (AudioToolbox on
//! macOS, Media Foundation on Windows). Input at a rate the encoder doesn't
//! take, like 88.2 or 96 kHz on Windows, is resampled to one it does.


mod audio;
mod convert;
mod rgb;

use std::fmt;

use zvidlib::{
    Codec, CodecImplementation, CodecProfile, ColorRange, CpuFrameSource, EncodedSample,
    EncoderConfig, FrameIndex, FrameSource, HardwarePreference, Limits, Orientation,
    PixelFormat as ZPixelFormat, VideoDimensions, VideoEncoder, VideoEncoderConfig,
    VideoEncoderFactory,
};

use super::block_on;
use crate::format::{FormatPreference, Rational};
use crate::frame::Frame;

pub use audio::{AAC_FRAME, AudioStream};
pub(super) use rgb::to_rgb32;

/// The encoder zvidlib created for a stream, for logs and stats.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EncoderInfo {
    /// `"hevc"` or `"av1"`.
    pub codec: &'static str,
    /// zvidlib's name for the backend, like `"VideoToolbox HEVC"`. For
    /// display only; it isn't stable across platforms or drivers.
    pub backend: String,
    /// Whether zvidlib chose dedicated hardware rather than software.
    pub hardware: bool,
}

impl fmt::Display for EncoderInfo {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let implementation = if self.hardware {
            "hardware"
        } else {
            "software"
        };
        write!(
            f,
            "{} via {} ({implementation})",
            self.codec.to_uppercase(),
            self.backend
        )
    }
}

/// One encoded video frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EncodedFrame {
    /// Which submitted frame this is, counting from zero. Encoders may drop
    /// frames to keep up, so indexes can skip.
    pub index: u64,
    /// Four-byte length-prefixed NAL units (HEVC) or OBUs (AV1).
    pub data: Vec<u8>,
    pub is_sync: bool,
}

/// Which video encoders to try.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum VideoEncoderChoice {
    /// zvidlib's pick for HEVC (hardware where there is one), then its
    /// native HEVC and AV1 encoders.
    #[default]
    Auto,
    /// zvidlib's native software encoders only (HEVC, then AV1).
    Software,
    /// zvidlib's native AV1 encoder only.
    Av1,
}

/// Target bitrate for a frame size and rate: about 0.12 bits per pixel,
/// roughly 7.5 Mb/s for 1080p30.
pub fn target_bitrate(width: u32, height: u32, fps: Rational) -> u32 {
    let bits = f64::from(width) * f64::from(height) * fps.as_f64() * 0.12;
    bits.clamp(500_000.0, 60_000_000.0) as u32
}

/// An opened video encoder and why earlier candidates were skipped.
pub type Opened = (VideoStream, Vec<String>);

/// Opens the first video encoder in `choice` that accepts `width`×`height`
/// frames scaled down to fit `max_size`. Returns the encoder and the
/// reasons earlier candidates were skipped.
pub fn open_video(
    width: u32,
    height: u32,
    fps: Rational,
    choice: VideoEncoderChoice,
    max_size: FormatPreference,
) -> Result<Opened, Vec<String>> {
    let (width, height) = max_size.fit_size(width, height);
    let mut skipped = Vec::new();
    let bitrate = target_bitrate(width, height, fps);
    let mut candidates = Vec::new();
    if choice == VideoEncoderChoice::Auto {
        // Platform encoders take BGRA as is, at any even size.
        candidates.push((
            HardwarePreference::Prefer,
            ZPixelFormat::Bgra8,
            width & !1,
            height & !1,
        ));
    }
    if choice != VideoEncoderChoice::Av1 {
        candidates.push((
            HardwarePreference::Avoid,
            ZPixelFormat::Rgba8,
            width & !15,
            height & !15,
        ));
    }
    candidates.push((
        HardwarePreference::Avoid,
        ZPixelFormat::Gray8,
        width & !7,
        height & !7,
    ));
    for (hardware, input_format, width, height) in candidates {
        let codec = if input_format == ZPixelFormat::Gray8 {
            Codec::Av1
        } else {
            Codec::Hevc
        };
        let opened = VideoStream::open(codec, hardware, input_format, width, height, fps, bitrate);
        match opened {
            Ok(mut encoder) => {
                encoder.max_size = max_size;
                return Ok((encoder, skipped));
            }
            Err(error) => skipped.push(format!(
                "{hardware:?} {codec:?} at {width}x{height}: {error}"
            )),
        }
    }
    Err(skipped)
}

/// A zvidlib video encoder fed from camera frames. HEVC takes BGRA or RGBA
/// and AV1 takes 8-bit gray, so frames are converted, scaled down to fit
/// `max_size`, and center-cropped to the encoder's size.
pub struct VideoStream {
    encoder: Box<dyn VideoEncoder>,
    codec: Codec,
    input_format: ZPixelFormat,
    width: u32,
    height: u32,
    frame_duration: u32,
    next: u64,
    limits: Limits,
    max_size: FormatPreference,
}

impl VideoStream {
    fn open(
        codec: Codec,
        hardware: HardwarePreference,
        input_format: ZPixelFormat,
        width: u32,
        height: u32,
        fps: Rational,
        bitrate: u32,
    ) -> Result<Self, String> {
        let limits = Limits::default();
        let (profile, configuration, factory): (_, _, Box<dyn VideoEncoderFactory>) = match codec {
            Codec::Hevc => (
                CodecProfile::HevcMain,
                bitrate.to_be_bytes().to_vec(),
                Box::new(zvidlib::native_hevc_video_encoder_factory()),
            ),
            _ => (
                CodecProfile::Av1Main,
                // base_q_idx: lossy at moderate quality.
                vec![120],
                Box::new(zvidlib::native_av1_video_encoder_factory()),
            ),
        };
        let dimensions = VideoDimensions::new(width, height, &limits).map_err(|e| e.to_string())?;
        let config = VideoEncoderConfig {
            codec,
            profile,
            coded_dimensions: dimensions,
            input_format,
            color_range: ColorRange::Limited,
            hardware,
            timescale: fps.num,
            frame_duration: fps.den,
            configuration,
        };
        let encoder = factory
            .create(&config, &limits)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            encoder,
            codec,
            input_format,
            width,
            height,
            frame_duration: fps.den,
            next: 0,
            limits,
            max_size: FormatPreference::default(),
        })
    }

    /// What zvidlib chose.
    pub fn info(&self) -> EncoderInfo {
        EncoderInfo {
            codec: self.codec_name(),
            backend: self.encoder.backend_name().to_string(),
            hardware: self.encoder.implementation() == CodecImplementation::Hardware,
        }
    }

    pub fn codec(&self) -> Codec {
        self.codec
    }

    /// `"hevc"` or `"av1"`.
    pub fn codec_name(&self) -> &'static str {
        match self.codec {
            Codec::Av1 => "av1",
            _ => "hevc",
        }
    }

    /// Size of the encoded picture.
    pub fn dimensions(&self) -> (u32, u32) {
        (self.width, self.height)
    }

    /// The complete codec configuration box.
    pub fn decoder_config(&self) -> Vec<u8> {
        self.encoder.config().decoder_config.clone()
    }

    pub fn encode(&mut self, frame: &Frame) -> Result<Vec<EncodedFrame>, String> {
        let input = self.convert(frame)?;
        let index = FrameIndex(self.next);
        self.next += 1;
        let source = FrameSource::Cpu(CpuFrameSource {
            frame: &input,
            orientation: Orientation::TopLeft,
        });
        let samples = block_on(self.encoder.encode(index, source)).map_err(|e| e.to_string())?;
        self.frames(samples)
    }

    /// Flushes frames still in flight.
    pub fn finish(&mut self) -> Result<Vec<EncodedFrame>, String> {
        let samples = block_on(self.encoder.finish()).map_err(|e| e.to_string())?;
        self.frames(samples)
    }

    /// zvidlib times frame `n` at `n` frame durations, which says which
    /// submitted frame each sample is.
    fn frames(&self, samples: Vec<EncodedSample>) -> Result<Vec<EncodedFrame>, String> {
        samples
            .into_iter()
            .map(|sample| {
                let dts = u64::try_from(sample.dts)
                    .map_err(|_| "the video encoder returned a negative timestamp")?;
                Ok(EncodedFrame {
                    index: dts / u64::from(self.frame_duration),
                    data: sample.data,
                    is_sync: sample.is_sync,
                })
            })
            .collect()
    }

    /// Whether `width`×`height` frames fill the encoder once scaled to fit
    /// `max_size`, give or take the few pixels its size was rounded down
    /// by. Frames that don't, such as a camera turned between landscape
    /// and portrait mid-take, are letterboxed instead.
    pub fn fits(&self, width: u32, height: u32) -> bool {
        let (fit_width, fit_height) = self.max_size.fit_size(width, height);
        (self.width..self.width + 16).contains(&fit_width)
            && (self.height..self.height + 16).contains(&fit_height)
    }
}

/// The codec configuration of an encoder, for an MP4 track.
pub fn encoder_config(codec: Codec, timescale: u32, decoder_config: Vec<u8>) -> EncoderConfig {
    EncoderConfig {
        codec,
        timescale,
        decoder_config,
    }
}
