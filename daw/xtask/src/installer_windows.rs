//! Installer naming and the Windows Inno Setup installer.

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::run;
use crate::sign::APP_NAME;

/// Inno Setup script for the Windows installer, relative to `/daw`.
const INNO_SCRIPT: &str = "installer/zvid-capture.iss";

/// Base name of the installer for `os`, without its extension. It carries
/// no version, so each build's installer replaces the published one under
/// the same name; the version is stamped inside the installer instead.
pub(crate) fn installer_name(os: &str) -> String {
    format!("zvid-capture-{os}")
}

/// Compiles the Windows installer for the bundles in `bundle_dir`, and the
/// desktop app there when `with_app`, with Inno Setup and returns its path.
pub(crate) fn package_windows(
    daw: &Path,
    bundle_dir: &Path,
    output: &Path,
    version: &str,
    with_app: bool,
) -> Result<PathBuf, String> {
    let iscc = find_iscc()
        .ok_or("Inno Setup 6 was not found; install it or set ISCC to the path of ISCC.exe")?;
    let name = format!("{}-setup", installer_name("windows"));
    run(
        Command::new(&iscc)
            .args(iscc_args(version, bundle_dir, output, &name, with_app))
            .arg(daw.join(INNO_SCRIPT)),
        "building the installer",
    )?;
    Ok(output.join(format!("{name}.exe")))
}

/// Inno Setup compiler defines for `zvid-capture.iss`. `AppExe` is only
/// defined when the desktop app is packaged too.
fn iscc_args(
    version: &str,
    bundle_dir: &Path,
    output: &Path,
    name: &str,
    with_app: bool,
) -> Vec<String> {
    // VERSIONINFO only takes numbers, so the build metadata is dropped there.
    let numeric = version.split(['+', '-']).next().unwrap_or(version);
    let mut args = vec![
        "/Q".into(),
        format!("/DAppVersion={version}"),
        format!("/DNumericVersion={numeric}"),
        format!("/DSourceDir={}", bundle_dir.display()),
        format!("/DOutputDir={}", output.display()),
        format!("/DOutputBaseFilename={name}"),
    ];
    if with_app {
        args.push(format!("/DAppExe={APP_NAME}.exe"));
    }
    args
}

/// `ISCC.exe`: `ISCC` from the environment, else Inno Setup 6's default
/// install location, else the one on `PATH`.
fn find_iscc() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("ISCC").filter(|path| !path.is_empty()) {
        return Some(PathBuf::from(path));
    }
    ["ProgramFiles(x86)", "ProgramFiles"]
        .iter()
        .filter_map(std::env::var_os)
        .map(|dir| PathBuf::from(dir).join("Inno Setup 6").join("ISCC.exe"))
        .find(|path| path.is_file())
        .or_else(|| {
            Command::new("iscc")
                .arg("/?")
                .output()
                .is_ok()
                .then(|| "iscc".into())
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daw_root;
    use std::fs;

    #[test]
    fn names_installers_without_a_version() {
        assert_eq!(installer_name("macos"), "zvid-capture-macos");
        assert_eq!(installer_name("windows"), "zvid-capture-windows");
    }

    #[test]
    fn inno_defines_the_app_only_when_packaged() {
        let dir = Path::new("bundle");
        let out = Path::new("out");
        let plugin_only = iscc_args("1.0.0+abc", dir, out, "zvid-capture-windows-setup", false);
        assert!(!plugin_only.iter().any(|arg| arg.starts_with("/DAppExe=")));
        let with_app = iscc_args("1.0.0+abc", dir, out, "zvid-capture-windows-setup", true);
        assert!(with_app.contains(&format!("/DAppExe={APP_NAME}.exe")));
    }

    #[test]
    fn passes_every_define_the_inno_script_uses() {
        let args = iscc_args(
            "0.1.0+c94f40e-dirty",
            Path::new("target/bundle"),
            Path::new("target/installer"),
            "zvid-capture-windows-setup",
            true,
        );
        assert!(args.contains(&"/DAppVersion=0.1.0+c94f40e-dirty".into()));
        assert!(args.contains(&"/DNumericVersion=0.1.0".into()));
        let script = fs::read_to_string(daw_root().join(INNO_SCRIPT)).unwrap();
        for arg in &args[1..] {
            let (define, _) = arg.trim_start_matches("/D").split_once('=').unwrap();
            assert!(
                script.contains(&format!("{{#{define}}}")),
                "{INNO_SCRIPT} does not use {define}"
            );
        }
        assert!(script.contains(r#"DestDir: "{commoncf64}\VST3\ZVID Capture.vst3""#));
        assert!(script.contains(r#"DestDir: "{app}""#));
    }
}
