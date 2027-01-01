// Folder walks and font-family lists behind the `list_media_files` and
// `list_font_families` commands.
use std::fs;
use std::path::{Path, PathBuf};

pub(crate) const MAX_LISTED_MEDIA_FILES: usize = 10_000;

fn is_hidden(path: &Path) -> bool {
  path
    .file_name()
    .and_then(|name| name.to_str())
    .is_some_and(|name| name.starts_with('.'))
}

pub(crate) fn collect_media_files(root: &Path, extensions: &[String], limit: usize) -> Vec<String> {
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

// Family names sorted case-insensitively, without blanks or duplicates.
pub(crate) fn sort_font_families(families: Vec<String>) -> Vec<String> {
  let mut families: Vec<String> = families
    .into_iter()
    .map(|family| family.trim().to_string())
    .filter(|family| !family.is_empty())
    .collect();
  families.sort_by_key(|family| (family.to_lowercase(), family.clone()));
  families.dedup();
  families
}
