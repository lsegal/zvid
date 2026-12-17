//! IPC commands, modeled on Tauri `invoke`.

use serde::Deserialize;
use serde_json::Value;

use super::Protocol;
use super::response::to_value;
use crate::model::{ErrorCode, UiError};

impl Protocol {
    /// Runs an IPC command with its JSON arguments.
    pub fn invoke(&self, command: &str, body: &[u8]) -> Result<Value, UiError> {
        #[derive(Deserialize)]
        struct IdArgs {
            id: String,
        }
        let id = || -> Result<String, UiError> {
            serde_json::from_slice::<IdArgs>(body)
                .map(|args| args.id)
                .map_err(|error| {
                    UiError::new(
                        ErrorCode::InvalidRequest,
                        format!("{command} needs {{\"id\": string}}: {error}"),
                    )
                })
        };
        let backend = &self.backend;
        match command {
            "getStatus" => to_value(backend.status()),
            "listCameras" => to_value(backend.cameras()),
            "selectCamera" => backend.select_camera(&id()?).map(|()| Value::Null),
            "refreshDevices" => backend.refresh_devices().and_then(to_value),
            "arm" => backend.arm().map(|()| Value::Null),
            "disarm" => backend.disarm().map(|()| Value::Null),
            "listTakes" => to_value(backend.takes()),
            "revealTake" => {
                let file = backend
                    .take_file(&id()?)
                    .ok_or_else(|| UiError::new(ErrorCode::NotFound, "unknown take"))?;
                if !file.path.is_file() {
                    return Err(UiError::new(
                        ErrorCode::NotFound,
                        "the take's file is missing",
                    ));
                }
                self.desktop.reveal(&file.path).map_err(|error| {
                    UiError::new(
                        ErrorCode::Internal,
                        format!("couldn't reveal the file: {error}"),
                    )
                })?;
                Ok(Value::Null)
            }
            "openPrivacySettings" => {
                self.desktop
                    .open_camera_privacy_settings()
                    .map_err(|error| {
                        UiError::new(
                            ErrorCode::Internal,
                            format!("couldn't open the privacy settings: {error}"),
                        )
                    })?;
                Ok(Value::Null)
            }
            "installLiveScript" => {
                let path = self.desktop.install_live_script().map_err(|error| {
                    let code = if error.kind() == std::io::ErrorKind::NotFound {
                        ErrorCode::NotFound
                    } else {
                        ErrorCode::Internal
                    };
                    UiError::new(
                        code,
                        format!("couldn't install the Live companion: {error}"),
                    )
                })?;
                Ok(serde_json::json!({ "path": path.to_string_lossy() }))
            }
            _ => Err(UiError::new(
                ErrorCode::InvalidRequest,
                format!("unknown command {command}"),
            )),
        }
    }
}
