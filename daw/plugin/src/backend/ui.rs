//! The [`Backend`] the editor calls.

use std::sync::atomic::Ordering;

use zvid_daw_core::CameraChoice;
use zvid_daw_ui::{
    Backend, Camera, CaptureInfo, Channels, ErrorCode, Status, TakeFile, TakeInfo, UiError,
    UiEvent, takes_from_state,
};

use super::map::StatusInputs;
use super::{CaptureBackend, lock, map};

impl Backend for CaptureBackend {
    fn cameras(&self) -> Vec<Camera> {
        map::cameras(&self.lock().devices)
    }

    fn select_camera(&self, id: &str) -> Result<(), UiError> {
        self.check_open()?;
        let (device, reopen) = {
            let inner = self.lock();
            if inner.capture.is_some() {
                return Err(UiError::new(
                    ErrorCode::InvalidRequest,
                    "Stop capturing before switching cameras.",
                ));
            }
            let device = inner
                .devices
                .iter()
                .find(|device| device.id.0 == id)
                .cloned();
            let open = inner.camera.is_some()
                && inner.error.is_none()
                && inner
                    .selected
                    .as_ref()
                    .is_some_and(|selected| selected.id.0 == id);
            (device, !open)
        };
        let device = match device {
            Some(device) => device,
            // The menu may be ahead of the list; look again.
            None => {
                self.refresh_devices()?;
                let inner = self.lock();
                inner
                    .devices
                    .iter()
                    .find(|device| device.id.0 == id)
                    .cloned()
                    .ok_or_else(|| {
                        UiError::new(ErrorCode::NotFound, "That camera is no longer connected.")
                    })?
            }
        };
        let choice = CameraChoice {
            id: device.id.0.clone(),
            name: device.name.clone(),
        };
        let changed = {
            let mut state = lock(&self.state);
            let changed = state.camera.as_ref() != Some(&choice);
            state.camera = Some(choice.clone());
            changed
        };
        self.lock().choice = Some(choice);
        if changed {
            (self.state_changed)();
        }
        if reopen {
            self.open_camera(device)
        } else {
            Ok(())
        }
    }

    fn refresh_devices(&self) -> Result<Vec<Camera>, UiError> {
        self.check_open()?;
        let devices = self
            .platform
            .devices()
            .map_err(|error| map::capture_error(&error))?;
        let mut inner = self.lock();
        inner.devices = devices;
        let cameras = map::cameras(&inner.devices);
        let retry = Self::camera_to_reopen(&inner, true);
        drop(inner);
        self.emit(&UiEvent::CamerasChanged(cameras.clone()));
        if let Some(device) = retry {
            let _ = self.open_camera(device);
        }
        Ok(cameras)
    }

    fn arm(&self) -> Result<(), UiError> {
        self.start_capture()
    }

    fn disarm(&self) -> Result<(), UiError> {
        let mut inner = self.lock();
        if inner.capture.is_none() {
            return Ok(());
        }
        self.stop_capture(&mut inner, false);
        drop(inner);
        self.emit_status();
        Ok(())
    }

    fn status(&self) -> Status {
        let inner = self.lock();
        map::status(StatusInputs {
            camera_id: inner.selected.as_ref().map(|device| device.id.0.as_str()),
            format: inner.camera.as_ref().map(|camera| camera.format),
            capture: inner.capture.as_ref().map(|active| CaptureInfo {
                elapsed_ms: active.started.elapsed().as_millis() as u64,
                takes: active.takes,
                dropped_frames: active.dropped,
            }),
            error: inner.error.as_ref(),
            live: inner.live,
        })
    }

    fn takes(&self) -> Vec<TakeInfo> {
        let state = lock(&self.state);
        takes_from_state(&state, |recording| {
            self.root_of(recording, state.record_root)
        })
    }

    fn take_file(&self, id: &str) -> Option<TakeFile> {
        let state = lock(&self.state);
        state
            .recordings
            .iter()
            .find(|recording| recording.id == id)
            .map(|recording| {
                TakeFile::from_recording(recording, &self.root_of(recording, state.record_root))
            })
    }

    fn channels(&self) -> &Channels {
        &self.channels
    }

    fn shutdown(&self) {
        self.closed.store(true, Ordering::Release);
        let mut inner = std::mem::take(&mut *self.lock());
        // Finish the file before the plugin can be unloaded.
        self.stop_capture(&mut inner, true);
        drop(inner);
        self.channels.preview.clear();
        self.join_monitor();
    }
}
