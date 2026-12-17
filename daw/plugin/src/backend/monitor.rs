//! The monitor thread, which applies take changes, hot-plug events,
//! recorder progress and the Live companion's status.

use std::sync::Weak;
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::Instant;

use zvid_daw_core::TakeChange;

use super::capture::{dimensions, frame_clock};
use super::{CaptureBackend, TICK, lock, log, map};

impl CaptureBackend {
    /// Forwards recorder progress, and fails a capture whose recorder or
    /// camera stopped.
    pub(super) fn tick(&self) {
        self.pump_audio(false);
        self.restore();
        let mut inner = self.lock();
        let mut changed = false;
        let stats = lock(&self.recorder).as_ref().map(|file| file.stats());
        if let (Some(active), Some(stats)) = (inner.capture.as_mut(), stats) {
            if stats.frame_clock != active.clock {
                active.clock = stats.frame_clock;
                if let Some(clock) = stats.frame_clock {
                    self.send(frame_clock(clock));
                }
            }
            if let Some(size) = stats.dimensions
                && Some(size) != active.dimensions
            {
                active.dimensions = Some(size);
                self.send(dimensions(size, self.platform.now_sec()));
            }
            if stats.frames_dropped != active.dropped {
                active.dropped = stats.frames_dropped;
                changed = true;
            }
            if let Some(error) = stats.error {
                drop(inner);
                self.fail(map::recording_failed(&error));
                return;
            }
        }
        if let Some(camera) = inner.camera.as_mut() {
            // Frames turned upright, or a source that rotated, change the
            // size shown.
            if let Some(displayed) = *lock(&camera.displayed) {
                let format = map::displayed_format(camera.format, displayed);
                if format != camera.format {
                    camera.format = format;
                    changed = true;
                }
            }
            let frames = camera.session.stats().frames;
            if frames != camera.frames {
                camera.frames = frames;
                camera.frames_at = Instant::now();
            } else if camera.frames_at.elapsed() >= self.stall {
                let capturing = inner.capture.is_some();
                drop(inner);
                self.fail(map::device_lost(
                    capturing,
                    "the camera stopped sending video",
                ));
                return;
            }
        }
        drop(inner);
        if changed {
            self.emit_status();
        }
    }

    /// Wakes the monitor thread and waits for it to see `closed` and end.
    /// When the monitor itself drops the last reference, it is already
    /// ending and cannot join itself.
    pub(super) fn join_monitor(&self) {
        let Some(thread) = lock(&self.monitor).take() else {
            return;
        };
        if thread.thread().id() == thread::current().id() {
            return;
        }
        thread.thread().unpark();
        if thread.join().is_err() {
            log("the backend thread panicked");
        }
    }
}

/// Runs until the backend is dropped: restores the stored camera, then
/// applies take changes, hot-plug events, recorder progress and the Live
/// companion's status.
pub(super) fn monitor(backend: Weak<CaptureBackend>, takes: Receiver<TakeChange>) {
    let (events, hotplug) = mpsc::channel();
    // The watcher lives on this thread and stops when it ends.
    let _watcher = {
        let Some(backend) = backend.upgrade() else {
            return;
        };
        backend.load_devices();
        backend.restore();
        backend
            .platform
            .watch(Box::new(move |event| {
                let _ = events.send(event);
            }))
            .inspect_err(|error| log(&format!("could not watch for cameras: {error}")))
            .ok()
    };
    loop {
        let Some(backend) = backend.upgrade().filter(|backend| !backend.is_closed()) else {
            return;
        };
        for change in takes.try_iter() {
            backend.take_changed(change);
        }
        for event in hotplug.try_iter() {
            backend.device_event(event);
        }
        backend.follow_live();
        backend.tick();
        drop(backend);
        // `shutdown` unparks it to stop without waiting out the tick.
        thread::park_timeout(TICK);
    }
}
