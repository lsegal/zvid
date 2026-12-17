//! Starting, moving and stopping the capture file, and the take changes
//! the control thread reports.

use std::thread;
use std::time::{Instant, SystemTime};

use zvid_capture::FormatPreference;
use zvid_capture::record::{FrameClock, RecordConfig, VideoEncoderChoice};
use zvid_daw_core::{Capture, Command, TakeChange};
use zvid_daw_ui::mock::rfc3339_utc;
use zvid_daw_ui::{ErrorCode, UiError};

use super::{Active, CaptureBackend, CaptureFile, Inner, lock, log, map};

impl CaptureBackend {
    /// Starts a capture file and arms the control thread.
    pub(super) fn start_capture(&self) -> Result<(), UiError> {
        let mut inner = self.lock();
        self.check_open()?;
        if inner.capture.is_some() {
            return Ok(());
        }
        let (Some(device), Some(camera), None) = (&inner.selected, &inner.camera, &inner.error)
        else {
            return Err(UiError::new(
                ErrorCode::InvalidRequest,
                "Choose a working camera before recording.",
            ));
        };
        let counter = inner.captures + 1;
        let audio = self.arm_audio();
        let root = self.capture_root();
        let record_root = root.kind;
        let file = self
            .platform
            .record(RecordConfig {
                root: root.clone(),
                counter,
                armed_at: self.platform.local_time(),
                fps: camera.fps,
                audio,
                video_encoder: VideoEncoderChoice::Auto,
                max_size: FormatPreference::default(),
            })
            .map_err(|error| {
                log(&format!("could not start recording: {error}"));
                UiError::new(
                    ErrorCode::Internal,
                    format!("Could not start recording: {error}."),
                )
            })?;
        let capture = Capture {
            filename: file.filename().to_string(),
            record_root,
            dimensions: [camera.format.width, camera.format.height],
            fps: camera.format.fps,
            camera: device.name.clone(),
            created_at: rfc3339_utc(SystemTime::now()),
        };
        match audio {
            Some(audio) => log(&format!(
                "recording to {} with {} Hz input audio",
                capture.filename, audio.sample_rate
            )),
            None => log(&format!(
                "recording to {} without audio: no input audio yet",
                capture.filename
            )),
        }
        let at = self.platform.now_sec();
        {
            // Both at once, so no tapped audio is discarded in between.
            let mut tapped = lock(&self.audio);
            tapped.format = audio;
            tapped.mismatched = false;
            *lock(&self.recorder) = Some(file);
        }
        self.send(Command::Arm { capture, at });
        inner.captures = counter;
        inner.capture = Some(Active {
            root,
            started: Instant::now(),
            takes: 0,
            dropped: 0,
            clock: None,
            dimensions: None,
        });
        drop(inner);
        self.emit_status();
        Ok(())
    }

    /// Stops the capture, if one is running, keeping what was recorded.
    /// The file is finalized on a worker thread, or before returning with
    /// `wait`.
    pub(super) fn stop_capture(&self, inner: &mut Inner, wait: bool) {
        let Some(active) = inner.capture.take() else {
            return;
        };
        // The audio tapped up to now belongs to this file.
        self.pump_audio(true);
        let file = lock(&self.recorder).take();
        let stats = file.as_ref().map(|file| file.stats());
        if let Some(size) = stats.as_ref().and_then(|stats| stats.dimensions)
            && Some(size) != active.dimensions
        {
            self.send(dimensions(size, self.platform.now_sec()));
        }
        if let Some(clock) = stats.and_then(|stats| stats.frame_clock) {
            // Place the take's end with the latest frame written.
            self.send(frame_clock(clock));
        }
        self.send(Command::Disarm {
            at: self.platform.now_sec(),
        });
        if let Some(file) = file {
            finish_file(file, wait);
        }
    }

    /// Moves the capture to a new file for the take that just opened, when
    /// the camera turned since the current file started. A file has one
    /// size, so the take would otherwise be letterboxed into the old
    /// orientation. The previous file is finalized on a worker thread.
    pub(super) fn next_file(&self, inner: &mut Inner) {
        let (Some(active), Some(device), Some(camera)) =
            (inner.capture.as_mut(), &inner.selected, &inner.camera)
        else {
            return;
        };
        let letterboxing = lock(&self.recorder)
            .as_ref()
            .is_some_and(|file| file.stats().letterboxing);
        if !letterboxing {
            return;
        }
        let audio = lock(&self.audio).format;
        let file = match self.platform.record(RecordConfig {
            root: active.root.clone(),
            counter: inner.captures,
            armed_at: self.platform.local_time(),
            fps: camera.fps,
            audio,
            video_encoder: VideoEncoderChoice::Auto,
            max_size: FormatPreference::default(),
        }) {
            Ok(file) => file,
            Err(error) => {
                // The take is letterboxed into the current file instead.
                log(&format!(
                    "could not start a file for the turned camera: {error}"
                ));
                return;
            }
        };
        let capture = Capture {
            filename: file.filename().to_string(),
            record_root: active.root.kind,
            dimensions: [camera.format.width, camera.format.height],
            fps: camera.format.fps,
            camera: device.name.clone(),
            created_at: rfc3339_utc(SystemTime::now()),
        };
        log(&format!(
            "the camera turned to {}x{}; recording the take to {}",
            capture.dimensions[0], capture.dimensions[1], capture.filename
        ));
        // The audio tapped up to now belongs to the previous file.
        self.pump_audio(false);
        let previous = {
            let _audio = lock(&self.audio);
            lock(&self.recorder).replace(file)
        };
        let Some(previous) = previous else {
            return;
        };
        let stats = previous.stats();
        if let Some(size) = stats.dimensions
            && Some(size) != active.dimensions
        {
            self.send(dimensions(size, self.platform.now_sec()));
        }
        if let Some(clock) = stats.frame_clock {
            self.send(frame_clock(clock));
        }
        self.send(Command::NextFile {
            capture,
            at: self.platform.now_sec(),
        });
        active.clock = None;
        active.dimensions = None;
        finish_file(previous, false);
    }

    pub(super) fn take_changed(&self, change: TakeChange) {
        let mut inner = self.lock();
        let opened = match (&change, inner.capture.as_mut()) {
            (TakeChange::Opened { index, .. }, Some(active)) => {
                active.takes = active.takes.max(index + 1);
                self.next_file(&mut inner);
                true
            }
            // The capture already ended, as for an unanchored capture's
            // single take; only its close is news.
            (TakeChange::Opened { .. }, None) => return,
            (TakeChange::Closed(_), _) => false,
        };
        drop(inner);
        let root = match &change {
            TakeChange::Closed(recording) => self.root_of(recording, lock(&self.state).record_root),
            TakeChange::Opened { .. } => self.documents_root.clone(),
        };
        self.emit(&map::take_event(&change, &root));
        if opened {
            self.emit_status();
        }
    }
}

/// Finishes a capture file on a worker thread, or before returning with
/// `wait`.
pub(super) fn finish_file(file: Box<dyn CaptureFile>, wait: bool) {
    let finish = move || match file.stop() {
        Ok(recorded) => log(&format!(
            "finished {} ({:.1} s)",
            recorded.filename, recorded.duration_sec
        )),
        Err(error) => log(&format!("could not finish the capture file: {error}")),
    };
    if wait {
        finish();
    } else if let Err(error) = thread::Builder::new()
        .name("zvid-capture-finish".to_string())
        .spawn(finish)
    {
        log(&format!("could not finish the capture file: {error}"));
    }
}

pub(super) fn dimensions((width, height): (u32, u32), at: f64) -> Command {
    Command::Dimensions {
        dimensions: [width, height],
        at,
    }
}

pub(super) fn frame_clock(clock: FrameClock) -> Command {
    Command::FrameClock {
        host_time: clock.host_time.as_nanos() as f64 / 1e9,
        file_sec: clock.file_sec,
    }
}
