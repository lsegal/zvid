// Reads a session file for `open_session`: its JSON, the media it
// references, and which of those the path grants let the webview use.
use crate::path_grants::{Granted, PathGrants};
use serde::Serialize;
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegisteredMedia {
  id: String,
  pub(crate) path: String,
  name: String,
  pub(crate) exists: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionOpenPayload {
  session_name: String,
  session_path: String,
  session: serde_json::Value,
  pub(crate) media_refs: Vec<RegisteredMedia>,
}

fn create_media_id(file_path: &str) -> String {
  let mut hasher = Sha1::new();
  hasher.update(file_path.as_bytes());
  format!("{:x}", hasher.finalize())[..16].to_string()
}

fn normalize_media_path(file_path: &str) -> String {
  PathBuf::from(file_path.trim()).to_string_lossy().to_string()
}

fn collect_session_media(session: &serde_json::Value) -> Vec<RegisteredMedia> {
  let mut media_paths: Vec<String> = Vec::new();

  if let Some(clips) = session.get("clips").and_then(serde_json::Value::as_array) {
    for clip in clips {
      if let Some(path) = clip.get("filePath").and_then(serde_json::Value::as_str) {
        let normalized = normalize_media_path(path);
        if !normalized.is_empty() && !media_paths.iter().any(|value| value == &normalized) {
          media_paths.push(normalized);
        }
      }
    }
  }

  if let Some(path) = session.get("audioFilename").and_then(serde_json::Value::as_str) {
    let normalized = normalize_media_path(path);
    if !normalized.is_empty() && !media_paths.iter().any(|value| value == &normalized) {
      media_paths.push(normalized);
    }
  }

  media_paths
    .into_iter()
    .map(|path| RegisteredMedia {
      id: create_media_id(&path),
      name: Path::new(&path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| path.clone()),
      exists: Path::new(&path).exists(),
      path,
    })
    .collect()
}

pub(crate) fn open_session_with(grants: &PathGrants, session_path: String) -> Result<(SessionOpenPayload, Vec<Granted>), String> {
  grants.check_path_scope(&session_path)?;
  let raw = fs::read_to_string(&session_path)
    .map_err(|error| format!("Failed to read session file: {error}"))?;
  let session: serde_json::Value =
    serde_json::from_str(&raw).map_err(|error| format!("Failed to parse session JSON: {error}"))?;

  let mut media_refs = collect_session_media(&session);
  let paths: Vec<String> = media_refs.iter().map(|media| media.path.clone()).collect();
  let mut newly_granted = Vec::new();
  for (media, (usable, granted)) in media_refs
    .iter_mut()
    .zip(grants.check_session_media(&session_path, &paths)?)
  {
    media.exists = usable;
    newly_granted.extend(granted);
  }

  Ok((
    SessionOpenPayload {
      session_name: Path::new(&session_path)
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| session_path.clone()),
      media_refs,
      session,
      session_path,
    },
    newly_granted,
  ))
}
