//! `cargo xtask bundle` and `cargo xtask host-test`: building and laying
//! out the plugin bundles, the desktop app beside them and their installer.

use std::fs;
use std::path::{Path, PathBuf};

use zvid_daw_core::PLUGIN_NAME;

use crate::build::{PLACEHOLDER_MARKER, build_commit, build_library, contains, stamped_version};
use crate::installer_macos::package_macos;
use crate::installer_windows::package_windows;
use crate::layout::{write_bundle, write_component};
use crate::live_script::{LIVE_SCRIPT, bundle_live_script, copy_live_script, live_script_source};
use crate::sign::{codesign, stage_app, staged_app_name};
use crate::{daw_root, host, target_dir};

/// Target of release macOS builds: Apple silicon only, Intel Macs aren't
/// supported.
const MACOS_RELEASE_TARGET: &str = "aarch64-apple-darwin";
/// Developer ID Application identity that signs release macOS bundles.
const CODESIGN_IDENTITY_ENV: &str = "ZVID_CODESIGN_IDENTITY";

/// Runs the host integration tests against the bundles in `--bundles <dir>`,
/// or else against freshly built debug bundles.
pub(crate) fn host_test(flags: &[String]) -> Result<(), String> {
    let (vst3, component) = match flags {
        [] => {
            let bundles = bundle(false, false, None)?;
            let extension = |ext: &str| {
                bundles
                    .iter()
                    .find(|path| path.extension().is_some_and(|found| found == ext))
                    .cloned()
            };
            let vst3 = extension("vst3").ok_or("bundling wrote no .vst3")?;
            (vst3, extension("component"))
        }
        [flag, dir] if flag == "--bundles" => {
            existing_bundles(Path::new(dir), cfg!(target_os = "macos"))?
        }
        _ => return Err("usage: cargo xtask host-test [--bundles <dir>]".into()),
    };
    host::host_test(&target_dir(&daw_root()), &vst3, component.as_deref())
}

/// The absolute paths of the `.vst3` bundle in `dir` and, with `component`,
/// of the `.component` bundle beside it.
fn existing_bundles(dir: &Path, component: bool) -> Result<(PathBuf, Option<PathBuf>), String> {
    let find = |ext: &str| {
        let path = dir.join(format!("{PLUGIN_NAME}.{ext}"));
        if !path.is_dir() {
            return Err(format!("{} is not a bundle", path.display()));
        }
        std::path::absolute(&path).map_err(|error| format!("{}: {error}", path.display()))
    };
    let vst3 = find("vst3")?;
    let component = if component {
        Some(find("component")?)
    } else {
        None
    };
    Ok((vst3, component))
}

/// Builds the plugin library and writes its `.vst3` bundle and, on macOS,
/// its `.component` bundle, copies the desktop app at `app` beside them,
/// then, with `installer`, writes the installer for all of them.
pub(crate) fn bundle(
    release: bool,
    installer: bool,
    app: Option<&Path>,
) -> Result<Vec<PathBuf>, String> {
    if installer && !release {
        return Err("--installer needs --release".into());
    }
    let app_name = app
        .map(|app| staged_app_name(app, std::env::consts::OS))
        .transpose()?;
    // Only release builds get a Developer ID signature; debug builds keep
    // the ad-hoc one.
    let identity = std::env::var(CODESIGN_IDENTITY_ENV)
        .ok()
        .filter(|identity| release && !identity.trim().is_empty())
        .unwrap_or_else(|| "-".into());
    let daw = daw_root();
    let version = bundle_version(&daw, release)?;
    let target = target_dir(&daw);
    let triple = (release && cfg!(target_os = "macos")).then_some(MACOS_RELEASE_TARGET);
    let library = build_library(&daw, &target, release, triple, &version)?;
    if release {
        refuse_placeholder_ui(&library)?;
    }
    let bundle = target.join("bundle").join(format!("{PLUGIN_NAME}.vst3"));
    write_bundle(
        &library,
        &bundle,
        std::env::consts::OS,
        std::env::consts::ARCH,
        &version,
    )?;
    bundle_live_script(&daw, &bundle)?;
    let mut bundles = vec![bundle];
    if cfg!(target_os = "macos") {
        let component = target
            .join("bundle")
            .join(format!("{PLUGIN_NAME}.component"));
        write_component(&library, &component, &version)?;
        bundle_live_script(&daw, &component)?;
        bundles.push(component);
        // Apple silicon refuses to load code whose signature does not cover
        // the bundle; an ad-hoc signature is enough for `auval` and local
        // hosts.
        for bundle in &bundles {
            codesign(bundle, &identity)?;
        }
    }
    let script = target
        .join("bundle")
        .join("live-remote-script")
        .join(LIVE_SCRIPT);
    copy_live_script(&live_script_source(&daw), &script)?;
    if let (Some(app), Some(name)) = (app, app_name) {
        let staged = target.join("bundle").join(name);
        stage_app(app, &staged)?;
        if cfg!(target_os = "macos") {
            codesign(&staged, &identity)?;
        }
        bundles.push(staged);
    }
    if installer {
        let package = write_installer(&daw, &target, &bundles, &version, app.is_some())?;
        bundles.push(package);
    }
    bundles.push(script);
    Ok(bundles)
}

/// The version the bundles carry: stamped with the commit for a release,
/// which also needs the built UI.
fn bundle_version(daw: &Path, release: bool) -> Result<String, String> {
    if !release {
        return Ok(env!("CARGO_PKG_VERSION").to_string());
    }
    // zvid-daw-ui would silently embed its placeholder page instead.
    if !daw.join("ui/dist/index.html").is_file() {
        return Err(
            "daw/ui/dist is missing; run `pnpm --dir daw/ui build` before a release bundle".into(),
        );
    }
    Ok(stamped_version(
        env!("CARGO_PKG_VERSION"),
        &build_commit(daw),
    ))
}

/// Fails when the release `library` embeds the placeholder UI.
fn refuse_placeholder_ui(library: &Path) -> Result<(), String> {
    let binary = fs::read(library).map_err(|error| format!("{}: {error}", library.display()))?;
    if contains(&binary, PLACEHOLDER_MARKER) {
        return Err(format!(
            "{} embeds the placeholder UI; rebuild daw/ui and try again",
            library.display()
        ));
    }
    Ok(())
}

/// Writes this OS's installer for `bundles` to `target/installer` and
/// returns its path.
fn write_installer(
    daw: &Path,
    target: &Path,
    bundles: &[PathBuf],
    version: &str,
    with_app: bool,
) -> Result<PathBuf, String> {
    let output = target.join("installer");
    if cfg!(target_os = "macos") {
        package_macos(target, bundles, &output, version)
    } else if cfg!(target_os = "windows") {
        package_windows(daw, &target.join("bundle"), &output, version, with_app)
    } else {
        Err(format!(
            "installers are not supported on {}",
            std::env::consts::OS
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch;

    #[test]
    fn installers_need_a_release_build() {
        let error = bundle(false, true, None).unwrap_err();
        assert!(error.contains("--release"), "{error}");
    }

    #[test]
    fn finds_existing_bundles_for_the_host_tests() {
        let dir = scratch("existing-bundles");
        let vst3 = dir.join(format!("{PLUGIN_NAME}.vst3"));
        fs::create_dir_all(&vst3).unwrap();

        assert_eq!(existing_bundles(&dir, false).unwrap(), (vst3.clone(), None));
        let error = existing_bundles(&dir, true).unwrap_err();
        assert!(error.contains(".component is not a bundle"), "{error}");

        let component = dir.join(format!("{PLUGIN_NAME}.component"));
        fs::create_dir_all(&component).unwrap();
        assert_eq!(
            existing_bundles(&dir, true).unwrap(),
            (vst3, Some(component))
        );
        assert!(existing_bundles(&dir.join("missing"), false).is_err());
        assert!(host_test(&["--bundles".into()]).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
