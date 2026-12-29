#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agent_relay;
mod chatgpt;
#[cfg(not(windows))]
mod midi;
mod path_grants;
#[cfg(any(windows, test))]
mod webview_permissions;

use agent_relay::AgentRelay;
use path_grants::{Granted, PathGrants};
use serde::{Deserialize, Serialize};
use sha1::{Digest, Sha1};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::{DialogExt, FileDialogBuilder};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RegisteredMedia {
  id: String,
  path: String,
  name: String,
  exists: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionOpenPayload {
  session_name: String,
  session_path: String,
  session: serde_json::Value,
  media_refs: Vec<RegisteredMedia>,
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

// Lets the asset protocol serve a newly granted file or folder.
fn allow_asset(app: &AppHandle, granted: &Granted) {
  let scope = app.asset_protocol_scope();
  let result = match granted {
    Granted::File(path) => scope.allow_file(path),
    Granted::Dir(path) => scope.allow_directory(path, true),
  };
  if let Err(error) = result {
    eprintln!("zvid: could not allow {granted:?} for media playback: {error}");
  }
}

fn grant_file(app: &AppHandle, grants: &PathGrants, path: &str) {
  if let Some(granted) = grants.grant_file(path) {
    allow_asset(app, &granted);
  }
}

// Grants the media a session refers to when it may (see
// `path_grants::session_may_grant`) and the file is there. Returns whether
// each path is now usable.
fn grant_session_media(
  grants: &PathGrants,
  session_path: &str,
  paths: &[String],
) -> Result<Vec<(bool, Option<Granted>)>, String> {
  grants.check(session_path)?;
  let session = path_grants::normalize(session_path).unwrap_or_default();
  Ok(
    paths
      .iter()
      .map(|raw| {
        let usable = path_grants::normalize(raw).is_some_and(|path| {
          path_grants::session_may_grant(&session, &path) && path.is_file()
        });
        if usable {
          (true, grants.grant_file(raw))
        } else {
          (false, None)
        }
      })
      .collect(),
  )
}

fn open_session_with(grants: &PathGrants, session_path: String) -> Result<(SessionOpenPayload, Vec<Granted>), String> {
  grants.check(&session_path)?;
  let raw = fs::read_to_string(&session_path)
    .map_err(|error| format!("Failed to read session file: {error}"))?;
  let session: serde_json::Value =
    serde_json::from_str(&raw).map_err(|error| format!("Failed to parse session JSON: {error}"))?;

  let mut media_refs = collect_session_media(&session);
  let paths: Vec<String> = media_refs.iter().map(|media| media.path.clone()).collect();
  let mut newly_granted = Vec::new();
  for (media, (usable, granted)) in media_refs
    .iter_mut()
    .zip(grant_session_media(grants, &session_path, &paths)?)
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

#[tauri::command]
fn open_session(
  app: AppHandle,
  grants: State<PathGrants>,
  session_path: String,
) -> Result<SessionOpenPayload, String> {
  let (payload, granted) = open_session_with(&grants, session_path)?;
  for granted in &granted {
    allow_asset(&app, granted);
  }
  Ok(payload)
}

// Grants the media files a Live set or project archive refers to, as
// open_session does for a bare session. Returns whether each is usable.
#[tauri::command]
fn resolve_session_media(
  app: AppHandle,
  grants: State<PathGrants>,
  session_path: String,
  paths: Vec<String>,
) -> Result<Vec<bool>, String> {
  Ok(
    grant_session_media(&grants, &session_path, &paths)?
      .into_iter()
      .map(|(usable, granted)| {
        if let Some(granted) = granted {
          allow_asset(&app, &granted);
        }
        usable
      })
      .collect(),
  )
}

#[tauri::command]
fn read_file_bytes(grants: State<PathGrants>, path: String) -> Result<Vec<u8>, String> {
  grants.check(&path)?;
  fs::read(&path).map_err(|error| format!("Failed to read file bytes: {error}"))
}

// Enough of a file to sniff its format without reading all of it.
#[tauri::command]
fn read_file_prefix(grants: State<PathGrants>, path: String, length: usize) -> Result<Vec<u8>, String> {
  read_prefix(&grants, &path, length)
}

fn read_prefix(grants: &PathGrants, path: &str, length: usize) -> Result<Vec<u8>, String> {
  use std::io::Read;

  grants.check(path)?;
  let file = fs::File::open(path).map_err(|error| format!("Failed to read file: {error}"))?;
  let mut prefix = Vec::with_capacity(length);
  file
    .take(length as u64)
    .read_to_end(&mut prefix)
    .map_err(|error| format!("Failed to read file: {error}"))?;
  Ok(prefix)
}

fn check_files(grants: &PathGrants, paths: &[String]) -> Result<Vec<bool>, String> {
  paths
    .iter()
    .map(|path| grants.check(path).map(|()| Path::new(path).is_file()))
    .collect()
}

#[tauri::command]
fn files_exist(grants: State<PathGrants>, paths: Vec<String>) -> Result<Vec<bool>, String> {
  check_files(&grants, &paths)
}

// Async so writing a large export runs off the main thread and the window
// stays responsive meanwhile.
#[tauri::command]
async fn write_file_bytes(grants: State<'_, PathGrants>, path: String, bytes: Vec<u8>) -> Result<(), String> {
  grants.check(&path)?;
  fs::write(&path, bytes).map_err(|error| format!("Failed to write file: {error}"))
}

#[derive(Deserialize)]
struct DialogFilter {
  name: String,
  extensions: Vec<String>,
}

fn dialog(app: &AppHandle, filter: Option<&DialogFilter>) -> FileDialogBuilder<tauri::Wry> {
  let mut builder = app.dialog().file();
  if let Some(window) = app.get_webview_window("main") {
    builder = builder.set_parent(&window);
  }
  if let Some(filter) = filter {
    let extensions: Vec<&str> = filter.extensions.iter().map(String::as_str).collect();
    builder = builder.add_filter(&filter.name, &extensions);
  }
  builder
}

fn picked(path: tauri_plugin_dialog::FilePath) -> Option<String> {
  path
    .into_path()
    .ok()
    .map(|path| path.to_string_lossy().into_owned())
}

// The native dialogs live here rather than in the webview so that what the
// user picks, and only that, is granted.
#[tauri::command]
async fn pick_session(app: AppHandle, grants: State<'_, PathGrants>) -> Result<Option<String>, String> {
  let filter = DialogFilter {
    name: "Session or Ableton Live Set".into(),
    extensions: ["zvd", "lvp", "als", "json"].map(String::from).to_vec(),
  };
  let path = dialog(&app, Some(&filter)).blocking_pick_file().and_then(picked);
  if let Some(path) = &path {
    grant_file(&app, &grants, path);
  }
  Ok(path)
}

#[tauri::command]
async fn pick_media(
  app: AppHandle,
  grants: State<'_, PathGrants>,
  multiple: bool,
) -> Result<Option<Vec<String>>, String> {
  let filter = DialogFilter {
    name: "Media".into(),
    extensions: path_grants::MEDIA_EXTENSIONS.iter().map(|value| value.to_string()).collect(),
  };
  let builder = dialog(&app, Some(&filter));
  let paths: Option<Vec<String>> = if multiple {
    builder
      .blocking_pick_files()
      .map(|paths| paths.into_iter().filter_map(picked).collect())
  } else {
    builder.blocking_pick_file().and_then(picked).map(|path| vec![path])
  };
  for path in paths.iter().flatten() {
    grant_file(&app, &grants, path);
  }
  Ok(paths)
}

#[tauri::command]
async fn pick_media_folder(app: AppHandle, grants: State<'_, PathGrants>) -> Result<Option<String>, String> {
  let path = dialog(&app, None).blocking_pick_folder().and_then(picked);
  if let Some(granted) = path.as_deref().and_then(|path| grants.grant_dir(path)) {
    allow_asset(&app, &granted);
  }
  Ok(path)
}

#[tauri::command]
async fn pick_save_path(
  app: AppHandle,
  grants: State<'_, PathGrants>,
  file_name: String,
  filter: Option<DialogFilter>,
) -> Result<Option<String>, String> {
  let path = dialog(&app, filter.as_ref())
    .set_file_name(file_name)
    .blocking_save_file()
    .and_then(picked);
  if let Some(path) = &path {
    grant_file(&app, &grants, path);
  }
  Ok(path)
}

const MAX_LISTED_MEDIA_FILES: usize = 10_000;

fn is_hidden(path: &Path) -> bool {
  path
    .file_name()
    .and_then(|name| name.to_str())
    .is_some_and(|name| name.starts_with('.'))
}

fn collect_media_files(root: &Path, extensions: &[String], limit: usize) -> Vec<String> {
  let mut found = Vec::new();
  let mut pending = vec![root.to_path_buf()];
  while let Some(dir) = pending.pop() {
    let Ok(entries) = fs::read_dir(&dir) else {
      continue;
    };
    // Symlinked folders are not followed so link cycles can't loop the walk.
    let mut entries: Vec<(PathBuf, bool)> = entries
      .flatten()
      .map(|entry| {
        let is_dir = entry.file_type().is_ok_and(|kind| kind.is_dir());
        (entry.path(), is_dir)
      })
      .collect();
    entries.sort();
    for (path, is_dir) in entries {
      if is_hidden(&path) {
        continue;
      }
      if is_dir {
        pending.push(path);
        continue;
      }
      let matches = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
          extensions
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(extension))
        });
      if matches {
        found.push(path.to_string_lossy().into_owned());
        if found.len() >= limit {
          return found;
        }
      }
    }
  }
  found
}

#[tauri::command]
fn list_media_files(
  grants: State<PathGrants>,
  root: String,
  extensions: Vec<String>,
) -> Result<Vec<String>, String> {
  grants.check(&root)?;
  let root = PathBuf::from(root);
  if !root.is_dir() {
    return Err(format!("Not a folder: {}", root.display()));
  }
  Ok(collect_media_files(&root, &extensions, MAX_LISTED_MEDIA_FILES))
}

// Family names sorted case-insensitively, without blanks or duplicates.
fn sort_font_families(families: Vec<String>) -> Vec<String> {
  let mut families: Vec<String> = families
    .into_iter()
    .map(|family| family.trim().to_string())
    .filter(|family| !family.is_empty())
    .collect();
  families.sort_by_key(|family| (family.to_lowercase(), family.clone()));
  families.dedup();
  families
}

// The font families installed on this machine, for webviews without the
// Local Font Access API (WKWebView and WebKitGTK).
#[tauri::command]
async fn list_font_families() -> Result<Vec<String>, String> {
  let families = font_kit::source::SystemSource::new()
    .all_families()
    .map_err(|error| format!("Failed to list fonts: {error}"))?;
  Ok(sort_font_families(families))
}

// The external-agent relay's state; `path` is its discovery file, removed
// on exit so a stale port is never advertised.
struct AgentRelayState {
  relay: Mutex<Option<Arc<AgentRelay>>>,
  path: Mutex<Option<PathBuf>>,
}

#[tauri::command]
fn agent_relay_ready(state: tauri::State<AgentRelayState>, ready: bool) {
  if let Some(relay) = state.relay.lock().unwrap().as_ref() {
    relay.set_ready(ready);
  }
}

#[tauri::command]
fn agent_relay_respond(state: tauri::State<AgentRelayState>, id: u64, response: serde_json::Value) {
  if let Some(relay) = state.relay.lock().unwrap().as_ref() {
    relay.respond(id, response);
  }
}

// The file an external agent asks to export to. The agent holds the relay
// token, so it acts for the user, and the path it names is granted.
fn relay_export_path(payload: &serde_json::Value) -> Option<&str> {
  if payload.get("method")?.as_str()? != "call" || payload.get("name")?.as_str()? != "export_video" {
    return None;
  }
  let arguments = payload.get("arguments")?;
  if arguments.get("destination")?.as_str()? != "path" {
    return None;
  }
  arguments.get("path")?.as_str()
}

fn start_agent_relay(app: &tauri::App) {
  let handle = app.handle().clone();
  let forward: Arc<agent_relay::Forward> = Arc::new(move |payload| {
    if let Some(path) = relay_export_path(&payload) {
      grant_file(&handle, &handle.state::<PathGrants>(), path);
    }
    handle
      .emit_to("main", agent_relay::REQUEST_EVENT, payload)
      .map_err(|error| error.to_string())
  });
  let started = app
    .path()
    .app_data_dir()
    .map_err(|error| error.to_string())
    .and_then(|dir| agent_relay::start(&dir, forward).map_err(|error| error.to_string()));
  match started {
    Ok((relay, path)) => {
      let state = app.state::<AgentRelayState>();
      *state.relay.lock().unwrap() = Some(relay);
      *state.path.lock().unwrap() = Some(path);
    }
    Err(error) => eprintln!("zvid: the external-agent relay could not start: {error}"),
  }
}

fn main() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_opener::init())
    .plugin(tauri_plugin_process::init())
    .plugin(tauri_plugin_updater::Builder::new().build())
    .manage(AgentRelayState {
      relay: Mutex::new(None),
      path: Mutex::new(None),
    })
    .setup(|app| {
      let dir = app.path().app_config_dir()?;
      let grants = PathGrants::load(dir.join(path_grants::STORE_FILE));
      for granted in grants.all() {
        allow_asset(app.handle(), &granted);
      }
      // The export smoke test's automation writes into a folder it names.
      #[cfg(debug_assertions)]
      if let Ok(output) = std::env::var("ZVID_AUTOMATION_OUTPUT_DIR") {
        if let Some(granted) = grants.grant_dir_unsaved(&output) {
          allow_asset(app.handle(), &granted);
        }
      }
      app.manage(grants);
      app.manage(chatgpt::ChatGpt::new(dir));
      #[cfg(not(windows))]
      app.manage(midi::MidiBackend::default());
      #[cfg(windows)]
      if let Some(window) = app.get_webview_window("main") {
        webview_permissions::grant_midi(&window)?;
      }
      start_agent_relay(app);
      Ok(())
    })
    .invoke_handler(tauri::generate_handler![
      open_session,
      resolve_session_media,
      pick_session,
      pick_media,
      pick_media_folder,
      pick_save_path,
      list_media_files,
      list_font_families,
      read_file_bytes,
      read_file_prefix,
      files_exist,
      write_file_bytes,
      agent_relay_ready,
      agent_relay_respond,
      chatgpt::chatgpt_status,
      chatgpt::chatgpt_sign_in,
      chatgpt::chatgpt_cancel_sign_in,
      chatgpt::chatgpt_sign_out,
      chatgpt::chatgpt_open_usage,
      chatgpt::chatgpt_respond,
      #[cfg(not(windows))]
      midi::midi_start,
      #[cfg(not(windows))]
      midi::midi_open,
      #[cfg(not(windows))]
      midi::midi_close
    ])
    .build(tauri::generate_context!())
    .expect("error while building tauri application")
    .run(|app, event| {
      if let tauri::RunEvent::Exit = event {
        if let Some(path) = app.state::<AgentRelayState>().path.lock().unwrap().take() {
          let _ = fs::remove_file(path);
        }
      }
    });
}

#[cfg(test)]
mod tests {
  use super::*;

  fn touch(path: &Path) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, b"").unwrap();
  }

  fn names(paths: &[String]) -> Vec<String> {
    let mut names: Vec<String> = paths
      .iter()
      .map(|path| Path::new(path).file_name().unwrap().to_string_lossy().into_owned())
      .collect();
    names.sort();
    names
  }

  #[test]
  fn lists_nested_media_and_skips_hidden_folders() {
    let root = tempfile::tempdir().unwrap();
    touch(&root.path().join("a.mp4"));
    touch(&root.path().join("notes.txt"));
    touch(&root.path().join("day1/cam/b.MOV"));
    touch(&root.path().join("day1/audio/c.wav"));
    touch(&root.path().join(".cache/hidden.mp4"));
    let extensions = vec!["mp4".to_string(), "mov".to_string(), "wav".to_string()];

    let found = collect_media_files(root.path(), &extensions, 100);

    assert_eq!(names(&found), vec!["a.mp4", "b.MOV", "c.wav"]);
    assert!(found.iter().all(|path| Path::new(path).is_absolute()));
  }

  fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
  }

  #[test]
  fn reads_file_prefix_and_checks_files() {
    let root = tempfile::tempdir().unwrap();
    let set = root.path().join("set.als");
    fs::write(&set, [0x1f, 0x8b, 0x08, 0x00]).unwrap();
    let set_path = text(&set);
    let grants = PathGrants::in_memory();
    grants.grant_dir(&text(root.path())).unwrap();

    assert_eq!(read_prefix(&grants, &set_path, 2).unwrap(), vec![0x1f, 0x8b]);
    assert_eq!(read_prefix(&grants, &set_path, 16).unwrap().len(), 4);
    assert_eq!(
      check_files(
        &grants,
        &[set_path, text(&root.path().join("missing.mp4")), text(root.path())]
      )
      .unwrap(),
      vec![true, false, false]
    );
  }

  #[test]
  fn refuses_files_never_granted() {
    let root = tempfile::tempdir().unwrap();
    let key = root.path().join(".ssh/id_ed25519");
    touch(&key);
    let grants = PathGrants::in_memory();
    grants.grant_file(&text(&root.path().join("clip.mp4"))).unwrap();

    assert!(read_prefix(&grants, &text(&key), 4).is_err());
    assert!(check_files(&grants, &[text(&key)]).is_err());
  }

  #[test]
  fn opening_a_session_grants_only_its_visible_media() {
    let home = tempfile::Builder::new().prefix("zvid-home").tempdir().unwrap();
    let clip = home.path().join("Movies/clip.mp4");
    let key = home.path().join(".ssh/id_ed25519.png");
    let notes = home.path().join("notes.txt");
    for path in [&clip, &key, &notes] {
      touch(path);
    }
    let session_path = home.path().join("Projects/show.zvd");
    fs::create_dir_all(session_path.parent().unwrap()).unwrap();
    let session = serde_json::json!({
      "clips": [
        { "filePath": text(&clip) },
        { "filePath": text(&key) },
        { "filePath": text(&notes) },
      ],
    });
    fs::write(&session_path, session.to_string()).unwrap();
    let grants = PathGrants::in_memory();

    assert!(open_session_with(&grants, text(&session_path)).is_err());

    grants.grant_file(&text(&session_path)).unwrap();
    let (payload, granted) = open_session_with(&grants, text(&session_path)).unwrap();
    let exists: Vec<bool> = payload.media_refs.iter().map(|media| media.exists).collect();
    assert_eq!(exists, vec![true, false, false]);
    assert_eq!(granted, vec![Granted::File(clip.clone())]);
    assert!(grants.allows(&text(&clip)));
    assert!(!grants.allows(&text(&key)));
    assert!(!grants.allows(&text(&notes)));
  }

  #[test]
  fn reads_the_export_path_of_relay_requests() {
    let export = serde_json::json!({
      "method": "call",
      "name": "export_video",
      "arguments": { "destination": "path", "path": "/exports/a.mp4" },
    });
    assert_eq!(relay_export_path(&export), Some("/exports/a.mp4"));

    let memory = serde_json::json!({
      "method": "call",
      "name": "export_video",
      "arguments": { "destination": "memory", "path": "/exports/a.mp4" },
    });
    assert_eq!(relay_export_path(&memory), None);
    let other = serde_json::json!({
      "method": "call",
      "name": "add_clip",
      "arguments": { "destination": "path", "path": "/exports/a.mp4" },
    });
    assert_eq!(relay_export_path(&other), None);
  }

  #[test]
  fn sorts_and_dedupes_font_families() {
    let families = vec![
      "Helvetica".to_string(),
      " Arial ".to_string(),
      "Arial".to_string(),
      String::new(),
      "courier New".to_string(),
    ];

    assert_eq!(
      sort_font_families(families),
      vec!["Arial", "courier New", "Helvetica"]
    );
  }

  #[test]
  fn caps_listed_media_files() {
    let root = tempfile::tempdir().unwrap();
    for index in 0..5 {
      touch(&root.path().join(format!("clip{index}.mp4")));
    }

    let found = collect_media_files(root.path(), &["mp4".to_string()], 3);

    assert_eq!(found.len(), 3);
  }
}
