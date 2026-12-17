//! Downloading and verifying the pinned Plugalyzer test host.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};

use super::run_quiet;

/// Plugalyzer release the tests run against.
pub(super) const HOST_VERSION: &str = "0.5.0";
const HOST_RELEASES: &str = "https://github.com/CrushedPixel/Plugalyzer/releases/download";

/// A pinned Plugalyzer release asset: a zip holding the one host binary.
struct HostAsset {
    os: &'static str,
    zip: &'static str,
    sha256: &'static str,
    binary: &'static str,
}

const HOST_ASSETS: &[HostAsset] = &[
    HostAsset {
        os: "macos",
        zip: "Plugalyzer_macOS.zip",
        sha256: "6f772b3d915e9303c79ae22353df8235f61a4ed5226912f9961fc2610cc7dc88",
        binary: "Plugalyzer",
    },
    HostAsset {
        os: "windows",
        zip: "Plugalyzer_Windows.zip",
        sha256: "564f95d1e797a94246c1914cbd0c41c0a13804c86f7b7be6f04d84847fd851ff",
        binary: "Plugalyzer.exe",
    },
];

/// Test signal: 48 kHz stereo, 96 × 1024 frames (about 2 s), so every tested

/// Downloads the pinned host into `target/test-host`, unless a verified copy
/// is already there, and returns the path of its binary.
pub fn fetch_test_host(target: &Path) -> Result<PathBuf, String> {
    let os = std::env::consts::OS;
    let asset = HOST_ASSETS
        .iter()
        .find(|asset| asset.os == os)
        .ok_or_else(|| format!("no test host is pinned for {os}"))?;
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    let dir = target
        .join("test-host")
        .join(format!("plugalyzer-{HOST_VERSION}"));
    let binary = dir.join(asset.binary);
    // The stamp records which archive the binary came from.
    let stamp = dir.join("sha256");
    if binary.is_file() && fs::read_to_string(&stamp).is_ok_and(|sum| sum == asset.sha256) {
        return Ok(binary);
    }
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|error| io(&dir, error))?;
    }
    fs::create_dir_all(&dir).map_err(|error| io(&dir, error))?;
    let zip = dir.join(asset.zip);
    let url = format!("{HOST_RELEASES}/v{HOST_VERSION}/{}", asset.zip);
    run_quiet(
        Command::new("curl")
            .args(["--silent", "--show-error", "--fail", "--location"])
            .args(["--retry", "3", "--output"])
            .arg(&zip)
            .arg(&url),
        &format!("downloading {url}"),
    )?;
    let bytes = fs::read(&zip).map_err(|error| io(&zip, error))?;
    let sum = sha256_hex(&bytes);
    if sum != asset.sha256 {
        return Err(format!(
            "{url} has SHA-256 {sum}, expected {}; refusing to run it",
            asset.sha256
        ));
    }
    // bsdtar, which macOS and Windows 10+ ship as `tar`, reads zips.
    run_quiet(
        Command::new("tar").arg("-xf").arg(&zip).arg("-C").arg(&dir),
        &format!("unpacking {}", zip.display()),
    )?;
    fs::remove_file(&zip).map_err(|error| io(&zip, error))?;
    if !binary.is_file() {
        return Err(format!("{} has no {}", asset.zip, asset.binary));
    }
    fs::write(&stamp, asset.sha256).map_err(|error| io(&stamp, error))?;
    Ok(binary)
}

/// The lowercase hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_a_host_for_every_platform_ci_tests() {
        for os in ["macos", "windows"] {
            let asset = HOST_ASSETS.iter().find(|asset| asset.os == os).unwrap();
            assert_eq!(asset.sha256.len(), 64);
            assert!(asset.sha256.bytes().all(|b| b.is_ascii_hexdigit()));
        }
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
