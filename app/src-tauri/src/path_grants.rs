//! The files and folders the user has granted the app, and the only paths
//! the path-taking commands and the asset protocol will touch.
//!
//! A path is granted when the user picks it in a native dialog, picks a
//! folder for import, opens a session that refers to it, or asks the
//! external-agent relay to export to it. Grants are stored in the app's
//! config folder so autosaved sessions and recent files still open after a
//! restart. A path never granted on this machine, such as a key under
//! `~/.ssh`, is refused even when a webview bug hands it to a command.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

/// The file under the app config folder that keeps the grants.
pub const STORE_FILE: &str = "path-grants.json";

/// Media file extensions, kept in step with `MEDIA_EXTENSIONS` in
/// `app/src/harness/media-extensions.ts` (a test checks they match).
pub const MEDIA_EXTENSIONS: &[&str] = &[
  "mp4", "mov", "mkv", "webm", "avi", "wav", "mp3", "m4a", "flac", "aif", "aiff", "opus", "ogg",
  "oga", "svg", "jpg", "jpeg", "png", "apng", "webp", "gif", "avif", "json", "lottie", "cube",
];

#[derive(Default, Serialize, Deserialize, PartialEq, Debug)]
struct Stored {
  #[serde(default)]
  files: BTreeSet<PathBuf>,
  #[serde(default)]
  dirs: BTreeSet<PathBuf>,
  // Granted for this launch only.
  #[serde(skip)]
  unsaved_dirs: BTreeSet<PathBuf>,
}

/// What changed when a grant was added, for the asset protocol scope.
#[derive(Debug, PartialEq)]
pub enum Granted {
  File(PathBuf),
  Dir(PathBuf),
}

#[derive(Default)]
pub struct PathGrants {
  state: Mutex<Stored>,
  store: Option<PathBuf>,
}

/// An absolute path with `.` and `..` resolved without touching the disk,
/// or `None` for a relative or empty path.
pub fn normalize(raw: &str) -> Option<PathBuf> {
  let raw = raw.trim();
  if raw.is_empty() {
    return None;
  }
  let path = Path::new(raw);
  if !path.is_absolute() {
    return None;
  }
  let mut normalized = PathBuf::new();
  for component in path.components() {
    match component {
      Component::CurDir => {}
      Component::ParentDir => {
        // `..` never climbs above the root or a Windows drive.
        let at_root = matches!(
          normalized.components().next_back(),
          None | Some(Component::RootDir | Component::Prefix(_))
        );
        if !at_root {
          normalized.pop();
        }
      }
      other => normalized.push(other.as_os_str()),
    }
  }
  Some(normalized)
}

// Windows paths compare without regard to case.
fn key(path: &Path) -> PathBuf {
  if cfg!(windows) {
    PathBuf::from(path.to_string_lossy().to_lowercase())
  } else {
    path.to_path_buf()
  }
}

fn extension(path: &Path) -> Option<String> {
  path
    .extension()
    .and_then(|value| value.to_str())
    .map(str::to_ascii_lowercase)
}

/// Whether a path names a media file by its extension.
pub fn has_media_extension(path: &Path) -> bool {
  extension(path).is_some_and(|value| MEDIA_EXTENSIONS.contains(&value.as_str()))
}

fn has_hidden_component(path: &Path) -> bool {
  path.components().any(|component| match component {
    Component::Normal(name) => name.to_string_lossy().starts_with('.'),
    _ => false,
  })
}

/// Whether a session file at `session` may grant the media path `media` it
/// refers to. Session and archive files can come from anyone, so they only
/// reach media files outside hidden folders (`~/.ssh`, `~/.aws`), and JSON,
/// which is also a Lottie extension, only beside or below the session.
pub fn session_may_grant(session: &Path, media: &Path) -> bool {
  if !has_media_extension(media) || has_hidden_component(media) {
    return false;
  }
  if extension(media).as_deref() == Some("json") {
    return session
      .parent()
      .is_some_and(|dir| key(media).starts_with(key(dir)));
  }
  true
}

impl PathGrants {
  /// Grants kept in memory only, for tests.
  #[cfg(test)]
  pub fn in_memory() -> Self {
    Self::default()
  }

  /// Loads the grants stored at `store`, starting empty when the file is
  /// missing or unreadable; later grants are saved back to it.
  pub fn load(store: PathBuf) -> Self {
    let state = fs::read_to_string(&store)
      .ok()
      .and_then(|raw| serde_json::from_str::<Stored>(&raw).ok())
      .unwrap_or_default();
    Self {
      state: Mutex::new(state),
      store: Some(store),
    }
  }

  /// Every stored grant, to replay into the asset protocol scope at launch.
  pub fn all(&self) -> Vec<Granted> {
    let state = self.state.lock().unwrap();
    state
      .files
      .iter()
      .cloned()
      .map(Granted::File)
      .chain(state.dirs.iter().cloned().map(Granted::Dir))
      .collect()
  }

  fn save(&self, state: &Stored) {
    let Some(store) = &self.store else {
      return;
    };
    let write = || -> std::io::Result<()> {
      if let Some(dir) = store.parent() {
        fs::create_dir_all(dir)?;
      }
      let raw = serde_json::to_string(state).map_err(std::io::Error::other)?;
      fs::write(store, raw)
    };
    if let Err(error) = write() {
      eprintln!("zvid: could not save file permissions: {error}");
    }
  }

  /// Grants one file. Returns the normalized path, or `None` when the path
  /// is not absolute.
  pub fn grant_file(&self, raw: &str) -> Option<Granted> {
    let path = normalize(raw)?;
    let mut state = self.state.lock().unwrap();
    if state.files.insert(path.clone()) {
      self.save(&state);
    }
    Some(Granted::File(path))
  }

  /// Grants a folder and everything below it.
  pub fn grant_dir(&self, raw: &str) -> Option<Granted> {
    let path = normalize(raw)?;
    let mut state = self.state.lock().unwrap();
    if state.dirs.insert(path.clone()) {
      self.save(&state);
    }
    Some(Granted::Dir(path))
  }

  /// Grants a folder for this launch only, without saving it.
  pub fn grant_dir_unsaved(&self, raw: &str) -> Option<Granted> {
    let path = normalize(raw)?;
    self.state.lock().unwrap().unsaved_dirs.insert(path.clone());
    Some(Granted::Dir(path))
  }

  /// Whether `raw` is a granted file or lies below a granted folder.
  pub fn allows(&self, raw: &str) -> bool {
    let Some(path) = normalize(raw) else {
      return false;
    };
    let path = key(&path);
    let state = self.state.lock().unwrap();
    state.files.iter().any(|file| key(file) == path)
      || state
        .dirs
        .iter()
        .chain(&state.unsaved_dirs)
        .any(|dir| path.starts_with(key(dir)))
  }

  /// `Ok` when `raw` is granted, otherwise the error the commands return.
  /// Every path-taking command calls this (or `check_path_scopes` or
  /// `check_session_media`) first; `app/scripts/check-tauri-path-commands.mjs`
  /// enforces it.
  pub fn check_path_scope(&self, raw: &str) -> Result<(), String> {
    if self.allows(raw) {
      Ok(())
    } else {
      Err(format!(
        "zvid has no permission to use {raw}. Open or save it through a file dialog first."
      ))
    }
  }
}

impl PathGrants {
  /// `check_path_scope` for each of `paths`.
  pub fn check_path_scopes(&self, paths: &[String]) -> Result<(), String> {
    paths.iter().try_for_each(|path| self.check_path_scope(path))
  }

  /// Checks that the session at `session_path` is granted, then grants the
  /// media it refers to that it may (see `session_may_grant`) and that is
  /// there. Returns whether each path is now usable, and what it granted.
  pub fn check_session_media(
    &self,
    session_path: &str,
    paths: &[String],
  ) -> Result<Vec<(bool, Option<Granted>)>, String> {
    self.check_path_scope(session_path)?;
    let session = normalize(session_path).unwrap_or_default();
    Ok(
      paths
        .iter()
        .map(|raw| {
          let usable = normalize(raw)
            .is_some_and(|path| session_may_grant(&session, &path) && path.is_file());
          if usable {
            (true, self.grant_file(raw))
          } else {
            (false, None)
          }
        })
        .collect(),
    )
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn abs(path: &Path) -> String {
    path.to_string_lossy().into_owned()
  }

  #[test]
  fn refuses_paths_never_granted() {
    let home = tempfile::tempdir().unwrap();
    let grants = PathGrants::in_memory();
    grants.grant_file(&abs(&home.path().join("Movies/clip.mp4"))).unwrap();

    let key = abs(&home.path().join(".ssh/id_ed25519"));
    assert!(!grants.allows(&key));
    let error = grants.check_path_scope(&key).unwrap_err();
    assert!(error.contains("no permission"), "{error}");
    assert!(error.contains("id_ed25519"), "{error}");
  }

  #[test]
  fn grants_files_and_folders() {
    let home = tempfile::tempdir().unwrap();
    let grants = PathGrants::in_memory();
    let clip = abs(&home.path().join("Movies/clip.mp4"));
    let folder = home.path().join("Footage");
    grants.grant_file(&clip).unwrap();
    grants.grant_dir(&abs(&folder)).unwrap();

    assert!(grants.allows(&clip));
    assert!(grants.allows(&abs(&folder.join("day1/a.mov"))));
    assert!(grants.allows(&abs(&folder)));
    // A sibling file or a folder that only shares a name prefix is not granted.
    assert!(!grants.allows(&abs(&home.path().join("Movies/other.mp4"))));
    assert!(!grants.allows(&abs(&home.path().join("Footage2/a.mov"))));
  }

  #[test]
  fn resolves_dot_dot_before_checking() {
    let home = tempfile::tempdir().unwrap();
    let grants = PathGrants::in_memory();
    let folder = home.path().join("Footage");
    grants.grant_dir(&abs(&folder)).unwrap();

    let escape = format!("{}/../.ssh/id_ed25519", abs(&folder));
    assert!(!grants.allows(&escape));
    let inside = format!("{}/day1/../a.mov", abs(&folder));
    assert!(grants.allows(&inside));
  }

  #[test]
  fn refuses_relative_and_empty_paths() {
    let grants = PathGrants::in_memory();
    assert!(grants.grant_file("clip.mp4").is_none());
    assert!(grants.grant_dir("").is_none());
    assert!(!grants.allows("clip.mp4"));
    assert!(!grants.allows(""));
  }

  #[test]
  fn keeps_grants_across_restarts() {
    let config = tempfile::tempdir().unwrap();
    let store = config.path().join("nested").join(STORE_FILE);
    let clip = abs(&config.path().join("clip.mp4"));
    let folder = abs(&config.path().join("Footage"));
    {
      let grants = PathGrants::load(store.clone());
      grants.grant_file(&clip).unwrap();
      grants.grant_dir(&folder).unwrap();
    }

    let reopened = PathGrants::load(store);
    assert!(reopened.allows(&clip));
    assert!(reopened.allows(&format!("{folder}/a.mov")));
    assert!(!reopened.allows(&abs(&config.path().join("other.mp4"))));
    assert_eq!(
      reopened.all(),
      vec![
        Granted::File(normalize(&clip).unwrap()),
        Granted::Dir(normalize(&folder).unwrap()),
      ]
    );
  }

  #[test]
  fn forgets_launch_only_grants_on_restart() {
    let config = tempfile::tempdir().unwrap();
    let store = config.path().join(STORE_FILE);
    let output = abs(&config.path().join("smoke"));
    {
      let grants = PathGrants::load(store.clone());
      grants.grant_dir_unsaved(&output).unwrap();
      assert!(grants.allows(&format!("{output}/a.mp4")));
    }

    assert!(!PathGrants::load(store).allows(&format!("{output}/a.mp4")));
  }

  #[test]
  fn starts_empty_from_a_corrupt_store() {
    let config = tempfile::tempdir().unwrap();
    let store = config.path().join(STORE_FILE);
    fs::write(&store, "not json").unwrap();

    let grants = PathGrants::load(store);
    assert!(grants.all().is_empty());
  }

  #[test]
  fn sessions_grant_only_visible_media() {
    // tempdir() names its folder `.tmp…`, which would itself be hidden.
    let home = tempfile::Builder::new().prefix("zvid-home").tempdir().unwrap();
    let session = home.path().join("Projects/show.zvd");

    assert!(session_may_grant(&session, &home.path().join("Movies/clip.MP4")));
    assert!(session_may_grant(&session, &home.path().join("Projects/anim/logo.json")));
    assert!(!session_may_grant(&session, &home.path().join(".ssh/id_ed25519")));
    assert!(!session_may_grant(&session, &home.path().join(".ssh/key.png")));
    assert!(!session_may_grant(&session, &home.path().join("notes.txt")));
    // JSON elsewhere could be credentials, so a session only reaches its own.
    assert!(!session_may_grant(
      &session,
      &home.path().join("Library/credentials.json")
    ));
  }

  #[test]
  fn media_extensions_match_the_web_app() {
    let source = include_str!("../../src/harness/media-extensions.ts");
    let list = source
      .split_once("MEDIA_EXTENSIONS = [")
      .and_then(|(_, rest)| rest.split_once("];"))
      .map(|(list, _)| list)
      .unwrap();
    let web: Vec<&str> = list
      .lines()
      .map(str::trim)
      .filter(|line| line.starts_with('"'))
      .map(|line| line.trim_end_matches(',').trim_matches('"'))
      .collect();

    assert_eq!(web, MEDIA_EXTENSIONS);
  }
}
