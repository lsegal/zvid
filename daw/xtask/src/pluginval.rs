//! Downloading and verifying the pinned pluginval release.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::{host, run};

/// pluginval release `cargo xtask validate` downloads.
const PLUGINVAL_VERSION: &str = "v1.0.4";

/// Each OS's pluginval release asset and its SHA-256.
const PLUGINVAL_ASSETS: &[(&str, &str, &str)] = &[
    (
        "macos",
        "pluginval_macOS.zip",
        "3c4c533bda0c5059eea3ddaea752d757ee2025041f0f47e6bcb0e87f6082b29f",
    ),
    (
        "windows",
        "pluginval_Windows.zip",
        "c08e61ce3b96db41636f8ec7e76f4c7e2c13ebdac7fa1b5a1f52b4f32ec715ab",
    ),
    (
        "linux",
        "pluginval_Linux.zip",
        "c01c49d8063965c4c2dea8324468336768f5c9139e0b1caebde14c2400b55352",
    ),
];

/// The pluginval release asset for `os` and its SHA-256.
fn pluginval_asset(os: &str) -> Result<(&'static str, &'static str), String> {
    PLUGINVAL_ASSETS
        .iter()
        .find(|(asset_os, _, _)| *asset_os == os)
        .map(|&(_, asset, sha256)| (asset, sha256))
        .ok_or_else(|| format!("pluginval has no release for {os}"))
}

/// The pluginval executable inside its unpacked release in `dir`.
fn pluginval_executable(dir: &Path, os: &str) -> PathBuf {
    match os {
        "macos" => dir.join("pluginval.app/Contents/MacOS/pluginval"),
        "windows" => dir.join("pluginval.exe"),
        _ => dir.join("pluginval"),
    }
}

/// Returns pluginval, downloading, checking and unpacking its release into
/// `target/tools` the first time.
pub(crate) fn fetch_pluginval(target: &Path) -> Result<PathBuf, String> {
    let os = std::env::consts::OS;
    let (asset, sha256) = pluginval_asset(os)?;
    let tools = target.join("tools");
    let dir = tools.join(format!("pluginval-{PLUGINVAL_VERSION}"));
    let executable = pluginval_executable(&dir, os);
    if executable.is_file() {
        return Ok(executable);
    }
    // Unpacked beside `dir` and renamed into place, so an interrupted fetch
    // never leaves a partial release that looks complete.
    let partial = tools.join(format!("pluginval-{PLUGINVAL_VERSION}.partial"));
    let _ = fs::remove_dir_all(&partial);
    fs::create_dir_all(&partial)
        .map_err(|error| format!("could not create {}: {error}", partial.display()))?;
    let archive = partial.join(asset);
    let url = format!(
        "https://github.com/Tracktion/pluginval/releases/download/{PLUGINVAL_VERSION}/{asset}"
    );
    println!("downloading {url}");
    run(
        Command::new("curl")
            .args(["--fail", "--silent", "--show-error", "--location"])
            .args(["--retry", "3", "--output"])
            .arg(&archive)
            .arg(&url),
        "downloading pluginval",
    )?;
    let bytes = fs::read(&archive)
        .map_err(|error| format!("could not read {}: {error}", archive.display()))?;
    let actual = host::sha256_hex(&bytes);
    if actual != sha256 {
        let _ = fs::remove_dir_all(&partial);
        return Err(format!(
            "{asset} has SHA-256 {actual}, expected {sha256}; not running it"
        ));
    }
    let mut unpack = match os {
        "macos" => {
            let mut ditto = Command::new("ditto");
            ditto.args(["-x", "-k"]).arg(&archive).arg(&partial);
            ditto
        }
        // Windows' own bsdtar reads zips; Git's GNU tar, often first on
        // PATH, doesn't.
        "windows" => {
            let root = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
            let mut tar = Command::new(Path::new(&root).join(r"System32\tar.exe"));
            tar.arg("-xf").arg(&archive).arg("-C").arg(&partial);
            tar
        }
        _ => {
            let mut unzip = Command::new("unzip");
            unzip.arg("-q").arg(&archive).arg("-d").arg(&partial);
            unzip
        }
    };
    run(&mut unpack, "unpacking pluginval")?;
    let _ = fs::remove_file(&archive);
    let _ = fs::remove_dir_all(&dir);
    fs::rename(&partial, &dir)
        .map_err(|error| format!("could not move pluginval to {}: {error}", dir.display()))?;
    if executable.is_file() {
        Ok(executable)
    } else {
        Err(format!("{asset} has no {}", executable.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_a_pluginval_release_for_each_ci_os() {
        for os in ["macos", "windows"] {
            let (asset, sha256) = pluginval_asset(os).unwrap();
            assert!(asset.ends_with(".zip"));
            assert_eq!(sha256.len(), 64);
            assert!(sha256.bytes().all(|byte| byte.is_ascii_hexdigit()));
        }
        assert!(pluginval_asset("plan9").is_err());
        assert_eq!(
            pluginval_executable(Path::new("p"), "macos"),
            Path::new("p/pluginval.app/Contents/MacOS/pluginval")
        );
        assert_eq!(
            pluginval_executable(Path::new("p"), "windows"),
            Path::new("p/pluginval.exe")
        );
    }
}
