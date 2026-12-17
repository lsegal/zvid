//! `cargo xtask check`: the "Rust only" rule and the zvidlib version pin.

use std::fs;
use std::path::{Path, PathBuf};

/// Extensions of sources the "Rust only" rule forbids under `/daw`.
const FORBIDDEN_EXTENSIONS: &[&str] = &["cpp", "cc", "mm"];

/// Directories that hold build output or third-party packages, not sources.
const SKIPPED_DIRS: &[&str] = &["target", "node_modules", ".git"];

pub(crate) fn check(daw: &Path) -> Result<(), Vec<String>> {
    let mut problems: Vec<String> = forbidden_sources(daw)
        .into_iter()
        .map(|path| format!("{} is not allowed: /daw is Rust only", path.display()))
        .collect();
    let bridge = daw.join("../app/export-bridge/Cargo.toml");
    match (zvidlib_version(&daw.join("Cargo.toml")), zvidlib_version(&bridge)) {
        (Some(ours), Some(theirs)) if ours == theirs => {}
        (ours, theirs) => problems.push(format!(
            "zvidlib in daw/Cargo.toml ({}) must be the same crates.io version as app/export-bridge ({})",
            ours.as_deref().unwrap_or("missing"),
            theirs.as_deref().unwrap_or("missing"),
        )),
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(problems)
    }
}

/// Every forbidden source file under `dir`, skipping build output.
fn forbidden_sources(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let skipped = path
                .file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| SKIPPED_DIRS.contains(&name));
            if !skipped {
                found.extend(forbidden_sources(&path));
            }
        } else if path
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| FORBIDDEN_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str()))
        {
            found.push(path);
        }
    }
    found.sort();
    found
}

/// The crates.io version of the `zvidlib` dependency declared in a Cargo
/// manifest, as `zvidlib = "0.4.1"` or `zvidlib = { version = "0.4.1", ... }`.
/// `None` when it is missing or comes from Git or a path instead.
fn zvidlib_version(manifest: &Path) -> Option<String> {
    let text = fs::read_to_string(manifest).ok()?;
    let line = text
        .lines()
        .find(|line| line.trim_start().starts_with("zvidlib ="))?;
    let (_, value) = line.split_once('=')?;
    let value = value.trim();
    let quoted = match value.strip_prefix('"') {
        Some(version) => version,
        None => {
            if value.contains("git =") || value.contains("path =") {
                return None;
            }
            value.split_once("version = \"")?.1
        }
    };
    let (version, _) = quoted.split_once('"')?;
    Some(version.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{daw_root, scratch};

    #[test]
    fn finds_cpp_sources_but_skips_build_output() {
        let dir = scratch("sources");
        fs::create_dir_all(dir.join("crates/a/src")).unwrap();
        fs::create_dir_all(dir.join("target/debug")).unwrap();
        fs::write(dir.join("crates/a/src/lib.rs"), "").unwrap();
        fs::write(dir.join("crates/a/src/shim.CPP"), "").unwrap();
        fs::write(dir.join("crates/a/view.mm"), "").unwrap();
        fs::write(dir.join("crates/a/x.cc"), "").unwrap();
        fs::write(dir.join("target/debug/gen.cpp"), "").unwrap();

        let names: Vec<String> = forbidden_sources(&dir)
            .iter()
            .map(|path| path.file_name().unwrap().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, ["shim.CPP", "view.mm", "x.cc"]);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reads_zvidlib_version() {
        let dir = scratch("version");
        let manifest = dir.join("Cargo.toml");
        let version = |dependency: &str| {
            fs::write(&manifest, format!("[dependencies]\n{dependency}\n")).unwrap();
            zvidlib_version(&manifest)
        };
        assert_eq!(version("zvidlib = \"0.4.1\"").as_deref(), Some("0.4.1"));
        assert_eq!(
            version("zvidlib = { version = \"0.4.1\", default-features = false }").as_deref(),
            Some("0.4.1"),
        );
        assert_eq!(
            version("zvidlib = { git = \"https://example.com/zvidlib\", rev = \"abc123\" }"),
            None,
        );
        assert_eq!(
            version("zvidlib = { path = \"../zvidlib\", version = \"0.4.1\" }"),
            None
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn repository_passes_checks() {
        assert_eq!(check(&daw_root()), Ok(()));
    }
}
