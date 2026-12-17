//! Encoding frames and timing the encoder's output on the frame grid.

use std::collections::VecDeque;

use zvidlib::{EncodedSample, SampleDependency};

use super::{Audio, Output, Video, Worker, take_slot};
use crate::frame::{Frame, Rotation};
use crate::record::encoder::{self, EncodedFrame};
use crate::record::timing::VideoClock;
use crate::record::{FRAME_QUEUE, FrameClock, RecordError, lock, log};

impl Worker {
    pub(super) fn on_frame(
        &self,
        frame: &Frame,
        video: &mut Option<Video>,
        audio: &mut Option<Audio>,
        output: &mut Output,
    ) -> Result<(), String> {
        // Encoders take pixels as they are, so turn portrait captures
        // upright here: the file then plays upright everywhere and its
        // dimensions are the displayed ones.
        let upright;
        let frame = if frame.rotation == Rotation::None {
            frame
        } else {
            upright = frame.upright();
            &upright
        };
        if video.is_none() {
            *video = Some(self.open_video(frame)?);
        }
        let video = video.as_mut().expect("opened above");
        self.check_fit(video, frame);
        let Some(slot) = video.clock.place(frame.pts) else {
            self.shared.stats().frames_skipped += 1;
            return Ok(());
        };
        let zero = video.clock.zero().expect("set by the first frame");
        video.in_flight.push_back((video.next_index, slot));
        video.next_index += 1;
        let encoded = video.encoder.encode(frame)?;
        let mut queue = lock(&self.shared.queue);
        // Keep the start-up allowance until its backlog has drained.
        queue.warm |= queue.frames < FRAME_QUEUE;
        drop(queue);
        self.shared.stats().frame_clock = Some(FrameClock {
            host_time: frame.pts,
            file_sec: video.clock.slot_sec(slot),
        });
        self.on_encoded(video, encoded, false, output)?;
        // Audio that arrived before the first frame can be placed now.
        if let Some(audio) = audio {
            for block in std::mem::take(&mut audio.pre_roll) {
                self.encode_audio(block, zero, audio, output)?;
            }
            audio.pre_roll_frames = 0;
        }
        Ok(())
    }

    /// Opens the video encoder for the first frame.
    fn open_video(&self, frame: &Frame) -> Result<Video, String> {
        let (encoder, skipped) = encoder::open_video(
            frame.width,
            frame.height,
            self.fps,
            self.choice,
            self.max_size,
        )
        .map_err(|reasons| RecordError::NoEncoder(reasons.join("; ")).to_string())?;
        let info = encoder.info();
        let mut stats = self.shared.stats();
        stats.video_encoder = Some(info.clone());
        stats.dimensions = Some(encoder.dimensions());
        for reason in skipped {
            log(&format!("skipped video encoder: {reason}"));
            stats
                .warnings
                .push(format!("skipped video encoder: {reason}"));
        }
        drop(stats);
        log(&format!(
            "recording {} at {}x{} {} fps with {}",
            self.filename,
            encoder.dimensions().0,
            encoder.dimensions().1,
            self.fps,
            info
        ));
        Ok(Video {
            encoder,
            clock: VideoClock::new(self.fps),
            in_flight: VecDeque::new(),
            next_index: 0,
            pending: None,
            written_slots: 0,
            letterboxed: false,
            letterboxing: false,
        })
    }

    /// Tracks whether `frame` fits the encoder or is letterboxed into it,
    /// warning the first time it is.
    fn check_fit(&self, video: &mut Video, frame: &Frame) {
        let fits = video.encoder.fits(frame.width, frame.height);
        if fits == video.letterboxing {
            video.letterboxing = !fits;
            self.shared.stats().letterboxing = !fits;
        }
        if !video.letterboxed && !fits {
            video.letterboxed = true;
            let (width, height) = video.encoder.dimensions();
            let warning = format!(
                "the camera changed to {}x{}; letterboxing into {width}x{height}",
                frame.width, frame.height
            );
            log(&warning);
            self.shared.stats().warnings.push(warning);
        }
    }

    /// Turns encoder output into timed samples. The last frame is held
    /// until the next one gives its duration, or `last` ends the stream.
    pub(super) fn on_encoded(
        &self,
        video: &mut Video,
        frames: Vec<EncodedFrame>,
        last: bool,
        output: &mut Output,
    ) -> Result<(), String> {
        for frame in frames {
            let (mut slot, dropped) = take_slot(&mut video.in_flight, frame.index)?;
            // Frames the encoder dropped: the frame before covers their slots.
            self.shared.stats().frames_dropped += dropped;
            if video.pending.is_none() && video.written_slots == 0 {
                // The file starts at the first frame the encoder kept.
                slot = 0;
            }
            if let Some((previous, data)) = video.pending.replace((slot, frame)) {
                self.write_video(video, previous, slot, data, output)?;
            }
        }
        if last {
            // Frames the encoder never returned.
            self.shared.stats().frames_dropped += video.in_flight.len() as u64;
            video.in_flight.clear();
        }
        if last && let Some((slot, data)) = video.pending.take() {
            self.write_video(video, slot, slot + 1, data, output)?;
        }
        Ok(())
    }

    pub(super) fn write_video(
        &self,
        video: &mut Video,
        slot: u64,
        next: u64,
        frame: EncodedFrame,
        output: &mut Output,
    ) -> Result<(), String> {
        let den = u64::from(self.fps.den);
        let sample = EncodedSample {
            data: frame.data,
            dts: (slot * den) as i64,
            pts: (slot * den) as i64,
            duration: u32::try_from((next - slot) * den).map_err(|_| "frame gap too long")?,
            is_sync: frame.is_sync,
            dependency: if frame.is_sync {
                SampleDependency::INDEPENDENT
            } else {
                SampleDependency::DEPENDENT
            },
        };
        video.written_slots = next;
        self.shared.stats().frames_written += 1;
        self.write(0, sample, Some(video), output)
    }
}
