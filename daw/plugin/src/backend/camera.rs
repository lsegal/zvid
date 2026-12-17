//! Listing, opening and restoring the camera, and following hot-plug
//! events and the Live companion.

use std::sync::{Arc, Mutex};
use std::time::Instant;

use zvid_capture::{Device, DeviceEvent};
use zvid_daw_core::CameraChoice;
use zvid_daw_ui::{ErrorCode, LiveInfo, UiError, UiEvent};

use super::{CaptureBackend, FrameSink, Inner, OpenCamera, PreviewSink, lock, log, map};

impl CaptureBackend {
    /// Lists the cameras for the first time.
    pub(super) fn load_devices(&self) {
        match self.platform.devices() {
            Ok(devices) => {
                let cameras = map::cameras(&devices);
                self.lock().devices = devices;
                self.emit(&UiEvent::CamerasChanged(cameras));
            }
            Err(error) => log(&format!("could not list cameras: {error}")),
        }
    }

    /// Opens the camera stored in the state if it changed since it was
    /// last applied: at start, and when the host loads a state.
    pub(super) fn restore(&self) {
        let choice = lock(&self.state).camera.clone();
        let mut inner = self.lock();
        if inner.choice == choice {
            return;
        }
        inner.choice = choice.clone();
        if inner.capture.is_some() {
            return;
        }
        let device = choice
            .as_ref()
            .and_then(|choice| map::find_choice(choice, &inner.devices))
            .cloned();
        drop(inner);
        // A camera that isn't connected yet opens when it appears.
        if let Some(device) = device {
            log(&format!("restoring camera {:?}", device.name));
            let _ = self.open_camera(device);
        }
    }

    /// Opens `device` in place of the current camera. The camera opens
    /// without the lock held, since the system may ask for permission.
    pub(super) fn open_camera(&self, device: Device) -> Result<(), UiError> {
        let (previous, generation) = {
            let mut inner = self.lock();
            self.check_open()?;
            if inner.capture.is_some() {
                return Err(UiError::new(
                    ErrorCode::InvalidRequest,
                    "Stop capturing before switching cameras.",
                ));
            }
            inner.generation += 1;
            inner.selected = Some(device.clone());
            inner.error = None;
            (inner.camera.take(), inner.generation)
        };
        drop(previous);
        self.channels.preview.clear();
        self.emit_status();

        let recorder = Arc::clone(&self.recorder);
        let displayed = Arc::new(Mutex::new(None));
        let sink_displayed = Arc::clone(&displayed);
        let frames: FrameSink = Box::new(move |frame| {
            *lock(&sink_displayed) = Some(frame.display_size());
            if let Some(file) = lock(&recorder).as_ref() {
                file.push_frame(Arc::clone(frame));
            }
        });
        let channels = Arc::clone(&self.channels);
        let preview: PreviewSink = Box::new(move |jpeg| channels.preview.publish(jpeg));
        let opened = self.platform.open(&device.id, frames, preview);

        let mut inner = self.lock();
        if inner.generation != generation || self.is_closed() {
            // Another camera was chosen meanwhile, and that one wins, or the
            // backend shut down.
            drop(inner);
            drop(opened);
            return Ok(());
        }
        match opened {
            Ok(session) => {
                let selection = session.selection();
                inner.camera = Some(OpenCamera {
                    session,
                    format: map::video_format(&selection),
                    displayed,
                    fps: selection.fps,
                    frames: 0,
                    frames_at: Instant::now(),
                });
                drop(inner);
                log(&format!(
                    "opened {:?} at {} ({} fps)",
                    device.name, selection.format, selection.fps
                ));
                self.emit_status();
                Ok(())
            }
            Err(error) => {
                log(&format!("could not open {:?}: {error}", device.name));
                let error = map::capture_error(&error);
                inner.error = Some(error.clone());
                drop(inner);
                self.channels.preview.clear();
                self.emit_status();
                self.emit(&UiEvent::Error(error.clone()));
                Err(error)
            }
        }
    }

    /// The camera to open without being asked: the chosen camera again
    /// after it failed, or the stored choice once it is connected. With
    /// `any_error`, any failure is retried (the Refresh devices button);
    /// otherwise only a camera that went away is.
    pub(super) fn camera_to_reopen(inner: &Inner, any_error: bool) -> Option<Device> {
        if inner.capture.is_some() || inner.camera.is_some() {
            return None;
        }
        let wanted = match (&inner.selected, &inner.error) {
            (Some(selected), Some(error))
                if any_error
                    || matches!(error.code, ErrorCode::DeviceLost | ErrorCode::NotFound) =>
            {
                CameraChoice {
                    id: selected.id.0.clone(),
                    name: selected.name.clone(),
                }
            }
            (None, _) => inner.choice.clone()?,
            _ => return None,
        };
        map::find_choice(&wanted, &inner.devices).cloned()
    }

    /// Stops the capture and closes the camera after a failure, and tells
    /// the editor why.
    pub(super) fn fail(&self, error: UiError) {
        log(&format!("camera failed: {}", error.message));
        let mut inner = self.lock();
        self.stop_capture(&mut inner, false);
        inner.generation += 1;
        let camera = inner.camera.take();
        inner.error = Some(error.clone());
        drop(inner);
        drop(camera);
        self.channels.preview.clear();
        self.emit_status();
        self.emit(&UiEvent::Error(error));
    }

    /// Emits a status when the Live companion connected, went away, or
    /// Live's record buttons changed.
    pub(super) fn follow_live(&self) {
        let live = self.live.get().as_ref().map(LiveInfo::from_status);
        let mut inner = self.lock();
        if inner.live == live {
            return;
        }
        inner.live = live;
        drop(inner);
        self.emit_status();
    }

    pub(super) fn device_event(&self, event: DeviceEvent) {
        let mut inner = self.lock();
        let lost = match &event {
            DeviceEvent::Removed(device) => {
                inner.devices.retain(|known| known.id != device.id);
                inner.camera.is_some()
                    && inner
                        .selected
                        .as_ref()
                        .is_some_and(|selected| selected.id == device.id)
            }
            DeviceEvent::Added(device) | DeviceEvent::Changed(device) => {
                match inner.devices.iter_mut().find(|known| known.id == device.id) {
                    Some(known) => *known = device.clone(),
                    None => inner.devices.push(device.clone()),
                }
                false
            }
        };
        let cameras = map::cameras(&inner.devices);
        let capturing = inner.capture.is_some();
        let reopen = Self::camera_to_reopen(&inner, false);
        drop(inner);
        self.emit(&UiEvent::CamerasChanged(cameras));
        if lost {
            self.fail(map::device_lost(capturing, "the camera was disconnected"));
        } else if let Some(device) = reopen {
            let _ = self.open_camera(device);
        }
    }
}
