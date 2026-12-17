//! `cargo xtask check-live`: whether Live can host in-process capture.

use std::fs;
use std::path::PathBuf;
use std::process::Command;

/// Entitlements Live must have for the plugin to capture in its process.
const LIVE_ENTITLEMENTS: &[&str] = &[
    "com.apple.security.device.camera",
    "com.apple.security.cs.disable-library-validation",
];

/// Checks that Live at `app`, or the newest Live 12 in `/Applications`, has
/// what the plugin's in-process camera capture relies on, and returns the
/// app it checked.
pub(crate) fn check_live(app: Option<PathBuf>) -> Result<PathBuf, String> {
    if !cfg!(target_os = "macos") {
        return Err("check-live only applies to macOS; Windows has no entitlements".into());
    }
    let app = match app {
        Some(app) => app,
        None => {
            let mut apps: Vec<PathBuf> = fs::read_dir("/Applications")
                .map_err(|error| format!("/Applications: {error}"))?
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| {
                    path.file_name()
                        .and_then(|name| name.to_str())
                        .is_some_and(|name| {
                            name.starts_with("Ableton Live 12") && name.ends_with(".app")
                        })
                })
                .collect();
            apps.sort();
            apps.pop()
                .ok_or("no Ableton Live 12 in /Applications; pass the app's path")?
        }
    };
    let entitlements = Command::new("codesign")
        .args(["--display", "--entitlements", "-", "--xml"])
        .arg(&app)
        .output()
        .map_err(|error| format!("could not run codesign: {error}"))?;
    if !entitlements.status.success() {
        return Err(format!(
            "reading the entitlements of {} failed: {}",
            app.display(),
            String::from_utf8_lossy(&entitlements.stderr).trim()
        ));
    }
    // Live's Info.plist may be binary; plutil prints it as XML either way.
    let info_plist = Command::new("plutil")
        .args(["-convert", "xml1", "-o", "-"])
        .arg(app.join("Contents/Info.plist"))
        .output()
        .map_err(|error| format!("could not run plutil: {error}"))?;
    let problems = live_host_problems(
        &String::from_utf8_lossy(&entitlements.stdout),
        &String::from_utf8_lossy(&info_plist.stdout),
    );
    if problems.is_empty() {
        Ok(app)
    } else {
        Err(format!(
            "{} {}; in-process capture needs the helper-app path from #196",
            app.display(),
            problems.join(", ")
        ))
    }
}

/// What Live lacks for in-process capture, given its entitlements and
/// `Info.plist` as XML property lists.
fn live_host_problems(entitlements: &str, info_plist: &str) -> Vec<String> {
    let mut problems: Vec<String> = LIVE_ENTITLEMENTS
        .iter()
        .filter(|key| !plist_key_is_true(entitlements, key))
        .map(|key| format!("lacks the {key} entitlement"))
        .collect();
    if !info_plist.contains("<key>NSCameraUsageDescription</key>") {
        problems.push("has no NSCameraUsageDescription".into());
    }
    problems
}

/// Whether the XML property list `plist` sets `key` to `true`.
fn plist_key_is_true(plist: &str, key: &str) -> bool {
    let marker = format!("<key>{key}</key>");
    plist
        .split_once(&marker)
        .is_some_and(|(_, rest)| rest.trim_start().starts_with("<true/>"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_live_for_camera_entitlements() {
        let entitlements = |camera: &str| {
            format!(
                "<plist><dict>\n\t<key>com.apple.security.cs.disable-library-validation</key>\n\t<true/>\n\t<key>com.apple.security.device.camera</key>\n\t{camera}\n</dict></plist>"
            )
        };
        let info = "<dict><key>NSCameraUsageDescription</key><string>Video</string></dict>";
        assert!(live_host_problems(&entitlements("<true/>"), info).is_empty());
        assert_eq!(
            live_host_problems(&entitlements("<false/>"), "<dict/>"),
            [
                "lacks the com.apple.security.device.camera entitlement",
                "has no NSCameraUsageDescription"
            ]
        );
        assert_eq!(live_host_problems("", info).len(), 2);
    }
}
