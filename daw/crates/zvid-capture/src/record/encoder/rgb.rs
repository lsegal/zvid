//! Fixed-point NV12 to RGBA/BGRA conversion.

use crate::frame::Frame;
use crate::preview::Converter;

/// Converts the `w`×`h` NV12 region at (`x0`, `y0`) to RGBA, or BGRA when
/// `bgra` is set. `x0` and `w` are even, so each pair of pixels shares one
/// chroma sample. This runs for every frame, so it works in fixed point.
pub(in crate::record) fn to_rgb32(
    frame: &Frame,
    x0: usize,
    y0: usize,
    w: usize,
    h: usize,
    bgra: bool,
) -> Vec<u8> {
    let tables = Tables::new(&Converter::new(frame.color.bt709, frame.color.full_range));
    let (r, b) = if bgra { (2, 0) } else { (0, 2) };
    let sw = frame.width as usize;
    let (luma, chroma) = (frame.luma(), frame.chroma());
    let mut out = vec![255; w * h * 4];
    for (row, pixels) in out.chunks_exact_mut(w * 4).enumerate() {
        let y = y0 + row;
        let luma = &luma[y * sw + x0..][..w];
        let chroma = &chroma[(y / 2) * sw + x0..][..w];
        for ((pair, luma), chroma) in pixels
            .chunks_exact_mut(8)
            .zip(luma.chunks_exact(2))
            .zip(chroma.chunks_exact(2))
        {
            let (u, v) = (usize::from(chroma[0]), usize::from(chroma[1]));
            let (dr, dg, db) = (tables.rv[v], tables.gu[u] + tables.gv[v], tables.bu[u]);
            for (pixel, &l) in pair.chunks_exact_mut(4).zip(luma) {
                let l = tables.y[usize::from(l)];
                pixel[r] = clamp_fixed(l + dr);
                pixel[1] = clamp_fixed(l + dg);
                pixel[b] = clamp_fixed(l + db);
            }
        }
    }
    out
}

/// [`Converter`]'s conversion as lookup tables with 16 fractional bits.
struct Tables {
    /// Luma, with the rounding offset folded in.
    y: [i32; 256],
    rv: [i32; 256],
    gu: [i32; 256],
    gv: [i32; 256],
    bu: [i32; 256],
}

impl Tables {
    fn new(convert: &Converter) -> Self {
        let fixed = |x: f32| (x * 65536.0).round() as i32;
        let mut tables = Self {
            y: [0; 256],
            rv: [0; 256],
            gu: [0; 256],
            gv: [0; 256],
            bu: [0; 256],
        };
        for i in 0..256 {
            let [_, gu, bu] = convert.chroma(i as u32, 128);
            let [rv, gv, _] = convert.chroma(128, i as u32);
            tables.y[i] = fixed(convert.luma(i as u32)) + (1 << 15);
            tables.rv[i] = fixed(rv);
            tables.gu[i] = fixed(gu);
            tables.gv[i] = fixed(gv);
            tables.bu[i] = fixed(bu);
        }
        tables
    }
}

fn clamp_fixed(value: i32) -> u8 {
    (value >> 16).clamp(0, 255) as u8
}
