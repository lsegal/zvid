//! Staging the desktop app and code signing the macOS bundles.

use std::fs;
use std::path::Path;
use std::process::Command;

use crate::run;

/// File stem of the desktop app, the `productName` in
/// `app/src-tauri/tauri.conf.json`.
pub(crate) const APP_NAME: &str = "zvid";

/// `codesign` arguments that sign with `identity`: ad-hoc for `-`, otherwise
/// a Developer ID signature with the hardened runtime and a secure
/// timestamp, which notarization requires.
fn codesign_args(identity: &str) -> Vec<&str> {
    if identity == "-" {
        vec!["--force", "--sign", "-"]
    } else {
        vec![
            "--force",
            "--options",
            "runtime",
            "--timestamp",
            "--sign",
            identity,
        ]
    }
}

/// Name the desktop app at `app` gets in `target/bundle` on `os`: `zvid.app`
/// for the bundle `tauri build` writes on macOS, `zvid.exe` for its
/// executable on Windows, whatever the build named it.
pub(crate) fn staged_app_name(app: &Path, os: &str) -> Result<String, String> {
    let extension = match os {
        "macos" => "app",
        "windows" => "exe",
        other => return Err(format!("the desktop app is not packaged on {other}")),
    };
    if app.extension().is_none_or(|found| found != extension) {
        return Err(format!(
            "{} is not the desktop app; --app takes its .{extension}",
            app.display()
        ));
    }
    if !app.exists() {
        return Err(format!(
            "{} does not exist; build the desktop app with `tauri build` first",
            app.display()
        ));
    }
    Ok(format!("{APP_NAME}.{extension}"))
}

/// Copies the desktop app at `source` to `destination`, replacing any older
/// copy.
pub(crate) fn stage_app(source: &Path, destination: &Path) -> Result<(), String> {
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    if destination.is_dir() {
        fs::remove_dir_all(destination).map_err(|error| io(destination, error))?;
    }
    if source.is_dir() {
        // ditto keeps the app bundle's symlinks and signature intact.
        run(
            Command::new("ditto").arg(source).arg(destination),
            &format!("staging {}", source.display()),
        )
    } else {
        fs::copy(source, destination)
            .map(drop)
            .map_err(|error| io(source, error))
    }
}

pub(crate) fn codesign(bundle: &Path, identity: &str) -> Result<(), String> {
    run(
        Command::new("codesign")
            .args(codesign_args(identity))
            .arg(bundle),
        &format!("signing {}", bundle.display()),
    )?;
    run(
        Command::new("codesign")
            .args(["--verify", "--strict", "--verbose=2"])
            .arg(bundle),
        &format!("verifying the signature of {}", bundle.display()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch;

    #[test]
    fn names_the_staged_desktop_app_per_os() {
        let dir = scratch("staged-app");
        let app = dir.join("zvid.app");
        let exe = dir.join("zvid-tauri.exe");
        fs::create_dir_all(&app).unwrap();
        fs::write(&exe, b"MZ").unwrap();
        assert_eq!(staged_app_name(&app, "macos"), Ok("zvid.app".into()));
        assert_eq!(staged_app_name(&exe, "windows"), Ok("zvid.exe".into()));
        let wrong = staged_app_name(&exe, "macos").unwrap_err();
        assert!(wrong.contains(".app"), "{wrong}");
        let missing = staged_app_name(&dir.join("zvid.exe"), "windows").unwrap_err();
        assert!(missing.contains("tauri build"), "{missing}");
        assert!(staged_app_name(&app, "linux").is_err());

        let staged = dir.join("bundle").join("zvid.exe");
        fs::create_dir_all(staged.parent().unwrap()).unwrap();
        stage_app(&exe, &staged).unwrap();
        stage_app(&exe, &staged).unwrap();
        assert_eq!(fs::read(&staged).unwrap(), b"MZ");
    }

    #[test]
    fn signs_ad_hoc_or_with_the_hardened_runtime() {
        assert_eq!(codesign_args("-"), ["--force", "--sign", "-"]);
        let identity = "Developer ID Application: ZVID (TEAM123456)";
        assert_eq!(
            codesign_args(identity),
            [
                "--force",
                "--options",
                "runtime",
                "--timestamp",
                "--sign",
                identity
            ]
        );
    }
}
