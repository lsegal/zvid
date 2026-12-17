//! Building the plugin library and stamping its version.

use std::path::{Path, PathBuf};
use std::process::Command;

use zvid_daw_core::BUILD_VERSION_ENV;

/// Name of the plugin cdylib, without platform prefix or suffix.
const LIBRARY: &str = "zvid_capture_plugin";

/// Text only the placeholder page `zvid-daw-ui` embeds when `daw/ui/dist` is
/// missing. Not its `data-zvid-placeholder` marker: `is_placeholder` looks
/// for that, so every build contains it.
pub(crate) const PLACEHOLDER_MARKER: &[u8] = b"The ZVID Capture UI was not built";

/// Builds the plugin cdylib, for `triple` when given, and returns its path.
/// Release builds bake the stamped `version` in through [`BUILD_VERSION_ENV`].
pub(crate) fn build_library(
    daw: &Path,
    target: &Path,
    release: bool,
    triple: Option<&str>,
    version: &str,
) -> Result<PathBuf, String> {
    let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
    let mut build = Command::new(cargo);
    build
        .current_dir(daw)
        .args(["build", "--package", "zvid-daw-plugin", "--lib"]);
    if release {
        build.arg("--release").env(BUILD_VERSION_ENV, version);
    }
    if let Some(triple) = triple {
        build.args(["--target", triple]);
    }
    let status = build
        .status()
        .map_err(|error| format!("could not run cargo: {error}"))?;
    if !status.success() {
        return Err(format!("building the plugin failed ({status})"));
    }
    let mut dir = target.to_path_buf();
    if let Some(triple) = triple {
        dir.push(triple);
    }
    Ok(dir.join(profile_dir(release)).join(library_name()))
}

fn profile_dir(release: bool) -> &'static str {
    if release { "release" } else { "debug" }
}

fn library_name() -> String {
    format!(
        "{}{LIBRARY}{}",
        std::env::consts::DLL_PREFIX,
        std::env::consts::DLL_SUFFIX
    )
}

/// The commit being built: `GITHUB_SHA` in CI, otherwise `git rev-parse
/// HEAD` with a `-dirty` suffix for uncommitted changes, or `dev` without
/// git. Mirrors `resolveAppCommit` in `app/src/build-info.ts`.
pub(crate) fn build_commit(daw: &Path) -> String {
    if let Ok(sha) = std::env::var("GITHUB_SHA")
        && !sha.trim().is_empty()
    {
        return sha.trim().to_string();
    }
    let git = |args: &[&str]| {
        Command::new("git")
            .current_dir(daw)
            .args(args)
            .output()
            .ok()
            .filter(|output| output.status.success())
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
    };
    match git(&["rev-parse", "HEAD"]) {
        Some(head) if !head.is_empty() => {
            let dirty = git(&["status", "--porcelain"]).is_some_and(|status| !status.is_empty());
            if dirty { format!("{head}-dirty") } else { head }
        }
        _ => "dev".into(),
    }
}

/// `0.1.0` + `c94f40e9151d…` -> `0.1.0+c94f40e`, keeping any `-dirty` marker;
/// a build without a real commit gets the bare version. Matches
/// `formatAppVersion` in `app/src/build-info.ts`.
pub(crate) fn stamped_version(version: &str, commit: &str) -> String {
    let (sha, dirty) = match commit.strip_suffix("-dirty") {
        Some(sha) => (sha, "-dirty"),
        None => (commit, ""),
    };
    let is_sha = (7..=40).contains(&sha.len()) && sha.bytes().all(|b| b.is_ascii_hexdigit());
    if is_sha {
        format!("{version}+{}{dirty}", &sha[..7])
    } else {
        version.to_string()
    }
}

pub(crate) fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[cfg(test)]
mod tests {
    use super::*;
    use zvid_au::component;

    #[test]
    fn stamps_version_with_short_commit() {
        let sha = "c94f40e9151d0b6a1f0c7c4a2b1d3e5f6a7b8c9d";
        assert_eq!(stamped_version("0.1.0", sha), "0.1.0+c94f40e");
        assert_eq!(
            stamped_version("0.1.0", &format!("{sha}-dirty")),
            "0.1.0+c94f40e-dirty"
        );
        assert_eq!(stamped_version("0.1.0", "dev"), "0.1.0");
        assert_eq!(stamped_version("0.1.0", "not-a-sha"), "0.1.0");
        // The AudioComponents version ignores the build metadata.
        assert_eq!(component::version_number("0.1.0+c94f40e"), 0x0000_0100);
    }

    #[test]
    fn detects_the_placeholder_ui() {
        // Only the page build.rs falls back to carries the marker, not the
        // runtime code that ends up in every binary.
        let build_script = include_bytes!("../../crates/zvid-daw-ui/build.rs");
        assert!(contains(build_script, PLACEHOLDER_MARKER));
        let assets = include_bytes!("../../crates/zvid-daw-ui/src/assets.rs");
        assert!(!contains(assets, PLACEHOLDER_MARKER));
    }
}
