//! Converting camera frames to the video encoder's input: color
//! conversion, scaling down to fit, center-cropping and letterboxing.

use zvidlib::{
    Codec, ColorRange, CpuFrameDestination, CpuFrameSource, CpuPlaneDestination, FrameDestination,
    FrameSource, Orientation, PixelFormat as ZPixelFormat, Plane, TransferPolicy, VideoDimensions,
    VideoFrame, execute_transfer,
};

use super::{VideoStream, to_rgb32};
use crate::frame::Frame;

impl VideoStream {
    pub(super) fn convert(&self, frame: &Frame) -> Result<VideoFrame, String> {
        let w = self.width as usize;
        let format = self.frame_format();
        let data = if self.fits(frame.width, frame.height) {
            self.cropped(frame)?
        } else {
            self.letterboxed(frame)?
        };
        let dimensions = VideoDimensions::new(self.width, self.height, &self.limits)
            .map_err(|e| e.to_string())?;
        let plane = Plane {
            data,
            stride: w * bytes_per_pixel(format),
        };
        VideoFrame::new(
            dimensions,
            format,
            ColorRange::Limited,
            vec![plane],
            &self.limits,
        )
        .map_err(|e| e.to_string())
    }

    /// The frame scaled down to fit `max_size` and center-cropped to the
    /// encoder's size, in the encoder's input format.
    fn cropped(&self, frame: &Frame) -> Result<Vec<u8>, String> {
        let (w, h) = (self.width as usize, self.height as usize);
        let (fit_width, fit_height) = self.max_size.fit_size(frame.width, frame.height);
        let (sw, sh) = (fit_width as usize, fit_height as usize);
        // Even offsets keep chroma sited on the same samples.
        let (x0, y0) = (((sw - w) / 2) & !1, ((sh - h) / 2) & !1);
        let format = self.frame_format();
        Ok(if (fit_width, fit_height) == (frame.width, frame.height) {
            self.pixels(frame, x0, y0, w, h)
        } else {
            let (width, height) = (frame.width as usize, frame.height as usize);
            let full = self.pixels(frame, 0, 0, width & !1, height);
            let scaled = self.scale(full, frame.width & !1, frame.height, fit_width, fit_height)?;
            if (sw, sh) == (w, h) {
                scaled
            } else {
                let bytes = bytes_per_pixel(format);
                let mut cropped = Vec::with_capacity(w * h * bytes);
                for row in scaled.chunks_exact(sw * bytes).skip(y0).take(h) {
                    cropped.extend_from_slice(&row[x0 * bytes..(x0 + w) * bytes]);
                }
                cropped
            }
        })
    }

    /// The whole frame scaled to fit inside the encoder's size and centered
    /// on black, in the encoder's input format.
    fn letterboxed(&self, frame: &Frame) -> Result<Vec<u8>, String> {
        let (w, h) = (self.width as usize, self.height as usize);
        let (width, height) = (frame.width & !1, frame.height);
        let (fw, fh) = (u64::from(width), u64::from(height));
        let (ew, eh) = (u64::from(self.width), u64::from(self.height));
        if fw == 0 || fh == 0 {
            return Err(format!("frame is {width}x{height}"));
        }
        let (to_width, to_height) = if fw * eh >= fh * ew {
            (ew, fh * ew / fw)
        } else {
            (fw * eh / fh, eh)
        };
        let even = |edge: u64| (edge as u32 & !1).max(2);
        let (to_width, to_height) = (even(to_width), even(to_height));
        let full = self.pixels(frame, 0, 0, width as usize, height as usize);
        let scaled = if (to_width, to_height) == (width, height) {
            full
        } else {
            self.scale(full, width, height, to_width, to_height)?
        };
        let format = self.frame_format();
        let bytes = bytes_per_pixel(format);
        let black: &[u8] = if format == ZPixelFormat::Gray8 {
            // Video-range luma, as the camera delivers it.
            &[16]
        } else {
            &[0, 0, 0, 255]
        };
        let mut out = black.repeat(w * h);
        let (sw, sh) = (to_width as usize, to_height as usize);
        let (x0, y0) = (((w - sw) / 2) & !1, ((h - sh) / 2) & !1);
        for (row, pixels) in scaled.chunks_exact(sw * bytes).enumerate() {
            let at = ((y0 + row) * w + x0) * bytes;
            out[at..at + sw * bytes].copy_from_slice(pixels);
        }
        Ok(out)
    }

    /// The encoder's input format.
    fn frame_format(&self) -> ZPixelFormat {
        if self.codec == Codec::Hevc {
            self.input_format
        } else {
            ZPixelFormat::Gray8
        }
    }

    /// The `w`×`h` region of `frame` at (`x0`, `y0`) in the encoder's input
    /// format. `x0` and `w` are even.
    fn pixels(&self, frame: &Frame, x0: usize, y0: usize, w: usize, h: usize) -> Vec<u8> {
        if self.codec == Codec::Hevc {
            let bgra = self.input_format == ZPixelFormat::Bgra8;
            to_rgb32(frame, x0, y0, w, h, bgra)
        } else {
            let (luma, sw) = (frame.luma(), frame.width as usize);
            let mut gray = Vec::with_capacity(w * h);
            for y in y0..y0 + h {
                gray.extend_from_slice(&luma[y * sw + x0..y * sw + x0 + w]);
            }
            gray
        }
    }

    /// Scales tightly packed pixels in the encoder's input format from
    /// `width`×`height` to `to_width`×`to_height` with zvidlib.
    fn scale(
        &self,
        data: Vec<u8>,
        width: u32,
        height: u32,
        to_width: u32,
        to_height: u32,
    ) -> Result<Vec<u8>, String> {
        let format = self.frame_format();
        let bytes = bytes_per_pixel(format);
        let error =
            |e: zvidlib::Error| format!("scaling {width}x{height} to {to_width}x{to_height}: {e}");
        let source = VideoFrame::new(
            VideoDimensions::new(width, height, &self.limits).map_err(error)?,
            format,
            ColorRange::Limited,
            vec![Plane {
                data,
                stride: width as usize * bytes,
            }],
            &self.limits,
        )
        .map_err(error)?;
        let stride = to_width as usize * bytes;
        let mut scaled = vec![0; stride * to_height as usize];
        let destination = CpuFrameDestination {
            dimensions: VideoDimensions::new(to_width, to_height, &self.limits).map_err(error)?,
            pixel_format: format,
            color_range: ColorRange::Limited,
            orientation: Orientation::TopLeft,
            planes: vec![CpuPlaneDestination {
                data: &mut scaled,
                stride,
            }],
        };
        execute_transfer(
            None,
            FrameSource::Cpu(CpuFrameSource {
                frame: &source,
                orientation: Orientation::TopLeft,
            }),
            FrameDestination::Cpu(destination),
            TransferPolicy::any(),
        )
        .map_err(error)?;
        Ok(scaled)
    }
}

fn bytes_per_pixel(format: ZPixelFormat) -> usize {
    if format == ZPixelFormat::Gray8 { 1 } else { 4 }
}
