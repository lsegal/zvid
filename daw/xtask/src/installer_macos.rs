//! The macOS `.pkg` installer.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::installer_windows::installer_name;
use crate::notary::{notarize, notary_args};
use crate::run;

/// Developer ID Installer identity that signs the macOS `.pkg`.
const INSTALLER_IDENTITY_ENV: &str = "ZVID_INSTALLER_IDENTITY";

/// Identifier of the macOS installer package's payload.
const PKG_IDENTIFIER: &str = "cc.zvid.capture.pkg";

/// Oldest macOS the installer package installs on: the plugin's minimum.
/// `pkgbuild` also picks the strongest payload compression this version
/// can extract.
const MACOS_MIN_VERSION: &str = "13.0";

/// Where the installers put the app and plugin bundles on macOS, relative to
/// `/`.
const MACOS_INSTALL_DIRS: &[(&str, &str)] = &[
    ("app", "Applications"),
    ("vst3", "Library/Audio/Plug-Ins/VST3"),
    ("component", "Library/Audio/Plug-Ins/Components"),
];

/// Builds the macOS installer package for the signed `bundles`, which
/// installs the app into `/Applications` and the plugins into
/// `/Library/Audio/Plug-Ins`, then signs, notarizes and
/// staples it when those are configured. Returns the package's path.
pub(crate) fn package_macos(
    target: &Path,
    bundles: &[PathBuf],
    output: &Path,
    version: &str,
) -> Result<PathBuf, String> {
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    let work = target.join("package");
    if work.exists() {
        fs::remove_dir_all(&work).map_err(|error| io(&work, error))?;
    }
    let root = work.join("root");
    let mut relative = Vec::new();
    for bundle in bundles {
        let name = bundle.file_name().expect("bundles have names");
        let extension = bundle.extension().and_then(|ext| ext.to_str());
        let (_, dir) = MACOS_INSTALL_DIRS
            .iter()
            .find(|(ext, _)| Some(*ext) == extension)
            .ok_or_else(|| format!("{} has no install location", bundle.display()))?;
        let path = Path::new(dir).join(name);
        // ditto keeps the bundles' symlinks and signatures intact.
        run(
            Command::new("ditto").arg(bundle).arg(root.join(&path)),
            &format!("staging {}", bundle.display()),
        )?;
        relative.push(path.to_string_lossy().into_owned());
    }
    let components = work.join("components.plist");
    fs::write(&components, component_plist(&relative)).map_err(|error| io(&components, error))?;
    let payload_dir = work.join("packages");
    fs::create_dir_all(&payload_dir).map_err(|error| io(&payload_dir, error))?;
    run(
        Command::new("pkgbuild")
            .arg("--root")
            .arg(&root)
            .arg("--component-plist")
            .arg(&components)
            .args(["--identifier", PKG_IDENTIFIER, "--version", version])
            .args(["--install-location", "/"])
            .args([
                "--compression",
                "latest",
                "--min-os-version",
                MACOS_MIN_VERSION,
            ])
            .arg(payload_dir.join("zvid-capture.pkg")),
        "building the installer payload",
    )?;
    let distribution = work.join("distribution.xml");
    fs::write(&distribution, distribution_xml(version))
        .map_err(|error| io(&distribution, error))?;
    fs::create_dir_all(output).map_err(|error| io(output, error))?;
    let package = output.join(format!("{}.pkg", installer_name("macos")));
    let installer_identity = std::env::var(INSTALLER_IDENTITY_ENV)
        .ok()
        .filter(|identity| !identity.trim().is_empty());
    let notary = notary_args(|name| std::env::var(name).ok())?;
    if notary.is_some() && installer_identity.is_none() {
        return Err(format!(
            "notarizing needs a signed installer; set {INSTALLER_IDENTITY_ENV}"
        ));
    }
    let mut productbuild = Command::new("productbuild");
    productbuild
        .arg("--distribution")
        .arg(&distribution)
        .arg("--package-path")
        .arg(&payload_dir);
    if let Some(identity) = &installer_identity {
        productbuild.args(["--sign", identity, "--timestamp"]);
    }
    run(productbuild.arg(&package), "building the installer")?;
    if installer_identity.is_none() {
        println!("warning: {INSTALLER_IDENTITY_ENV} is not set; the installer is unsigned");
        return Ok(package);
    }
    run(
        Command::new("pkgutil")
            .arg("--check-signature")
            .arg(&package),
        "checking the installer signature",
    )?;
    match notary {
        Some(credentials) => notarize(&package, &credentials)?,
        None => println!("warning: notary credentials are not set; the installer is not notarized"),
    }
    Ok(package)
}

/// `pkgbuild` component list for bundles at the root-relative `paths`. It
/// installs them exactly there: without it, the installer "upgrades" a copy
/// the user moved elsewhere instead.
fn component_plist(paths: &[String]) -> String {
    let entries: String = paths
        .iter()
        .map(|path| {
            format!(
                "\t<dict>
\t\t<key>BundleHasStrictIdentifier</key>
\t\t<true/>
\t\t<key>BundleIsRelocatable</key>
\t\t<false/>
\t\t<key>BundleIsVersionChecked</key>
\t\t<false/>
\t\t<key>BundleOverwriteAction</key>
\t\t<string>upgrade</string>
\t\t<key>RootRelativeBundlePath</key>
\t\t<string>{path}</string>
\t</dict>
"
            )
        })
        .collect();
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
{entries}</array>
</plist>
"#
    )
}

/// `productbuild` distribution for the payload package: installs only on
/// Apple silicon, which the arm64-only binaries need, only to the system
/// volume, and needs [`MACOS_MIN_VERSION`], the plugin's minimum.
fn distribution_xml(version: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="utf-8"?>
<installer-gui-script minSpecVersion="2">
    <title>ZVID</title>
    <options customize="never" require-scripts="false" hostArchitectures="arm64"/>
    <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
    <volume-check>
        <allowed-os-versions>
            <os-version min="{MACOS_MIN_VERSION}"/>
        </allowed-os-versions>
    </volume-check>
    <choices-outline>
        <line choice="default">
            <line choice="{PKG_IDENTIFIER}"/>
        </line>
    </choices-outline>
    <choice id="default"/>
    <choice id="{PKG_IDENTIFIER}" visible="false">
        <pkg-ref id="{PKG_IDENTIFIER}"/>
    </choice>
    <pkg-ref id="{PKG_IDENTIFIER}" version="{version}" onConclusion="none">zvid-capture.pkg</pkg-ref>
</installer-gui-script>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pins_macos_bundles_to_the_system_folders() {
        let plist = component_plist(&[
            "Applications/zvid.app".into(),
            "Library/Audio/Plug-Ins/VST3/ZVID Capture.vst3".into(),
            "Library/Audio/Plug-Ins/Components/ZVID Capture.component".into(),
        ]);
        assert_eq!(plist.matches("<dict>").count(), 3);
        assert_eq!(
            plist
                .matches("<key>BundleIsRelocatable</key>\n\t\t<false/>")
                .count(),
            3
        );
        assert!(plist.contains("<string>Applications/zvid.app</string>"));
        assert!(
            plist.contains(
                "<string>Library/Audio/Plug-Ins/Components/ZVID Capture.component</string>"
            )
        );
        let dirs: Vec<&str> = MACOS_INSTALL_DIRS.iter().map(|(_, dir)| *dir).collect();
        assert_eq!(
            dirs,
            [
                "Applications",
                "Library/Audio/Plug-Ins/VST3",
                "Library/Audio/Plug-Ins/Components"
            ]
        );
    }

    #[test]
    fn describes_the_macos_installer() {
        let xml = distribution_xml("0.1.0+c94f40e");
        assert!(xml.contains("<title>ZVID</title>"));
        assert!(xml.contains(r#"<os-version min="13.0"/>"#));
        assert!(xml.contains(r#"hostArchitectures="arm64""#));
        assert!(xml.contains(
            r#"<pkg-ref id="cc.zvid.capture.pkg" version="0.1.0+c94f40e" onConclusion="none">zvid-capture.pkg</pkg-ref>"#
        ));
        assert!(xml.contains(r#"enable_localSystem="true""#));
        assert!(xml.contains(r#"enable_currentUserHome="false""#));
    }
}
