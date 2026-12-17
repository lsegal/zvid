//! Laying out the `.vst3` and `.component` bundles around the library.

use std::fs;
use std::path::Path;

use zvid_au::component;
use zvid_daw_core::PLUGIN_NAME;

const BUNDLE_IDENTIFIER: &str = "cc.zvid.capture.vst3";

/// Lays out an AUv2 bundle around `library`, replacing any existing bundle:
///
/// ```text
/// ZVID Capture.component/Contents/
///   MacOS/ZVID Capture, Info.plist, PkgInfo
/// ```
pub(crate) fn write_component(library: &Path, bundle: &Path, version: &str) -> Result<(), String> {
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    if bundle.exists() {
        fs::remove_dir_all(bundle).map_err(|error| io(bundle, error))?;
    }
    let contents = bundle.join("Contents");
    let binary_dir = contents.join("MacOS");
    fs::create_dir_all(&binary_dir).map_err(|error| io(&binary_dir, error))?;
    fs::copy(library, binary_dir.join(component::EXECUTABLE))
        .map_err(|error| io(library, error))?;
    let plist = contents.join("Info.plist");
    fs::write(&plist, component::info_plist(version)).map_err(|error| io(&plist, error))?;
    let pkg_info = contents.join("PkgInfo");
    fs::write(&pkg_info, "BNDL????").map_err(|error| io(&pkg_info, error))?;
    Ok(())
}

/// Lays out a VST3 bundle around `library`, replacing any existing bundle:
///
/// ```text
/// ZVID Capture.vst3/Contents/
///   MacOS/ZVID Capture, Info.plist, PkgInfo   (macOS)
///   x86_64-win/ZVID Capture.vst3              (Windows)
///   x86_64-linux/ZVID Capture.so              (Linux)
///   Resources/moduleinfo.json
/// ```
pub(crate) fn write_bundle(
    library: &Path,
    bundle: &Path,
    os: &str,
    arch: &str,
    version: &str,
) -> Result<(), String> {
    let contents = bundle.join("Contents");
    let arch = match arch {
        "aarch64" => "arm64",
        other => other,
    };
    let binary = match os {
        "macos" => contents.join("MacOS").join(PLUGIN_NAME),
        "windows" => contents
            .join(format!("{arch}-win"))
            .join(format!("{PLUGIN_NAME}.vst3")),
        "linux" => contents
            .join(format!("{arch}-linux"))
            .join(format!("{PLUGIN_NAME}.so")),
        other => return Err(format!("VST3 bundles are not supported on {other}")),
    };
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    if bundle.exists() {
        fs::remove_dir_all(bundle).map_err(|error| io(bundle, error))?;
    }
    let binary_dir = binary.parent().expect("binary has a parent");
    fs::create_dir_all(binary_dir).map_err(|error| io(binary_dir, error))?;
    fs::copy(library, &binary).map_err(|error| io(library, error))?;
    let resources = contents.join("Resources");
    fs::create_dir_all(&resources).map_err(|error| io(&resources, error))?;
    let module_info = resources.join("moduleinfo.json");
    fs::write(&module_info, zvid_vst3::moduleinfo::module_info(version))
        .map_err(|error| io(&module_info, error))?;
    if os == "macos" {
        let plist = contents.join("Info.plist");
        fs::write(&plist, info_plist(version)).map_err(|error| io(&plist, error))?;
        let pkg_info = contents.join("PkgInfo");
        fs::write(&pkg_info, "BNDL????").map_err(|error| io(&pkg_info, error))?;
    }
    Ok(())
}

fn info_plist(version: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>English</string>
	<key>CFBundleExecutable</key>
	<string>{PLUGIN_NAME}</string>
	<key>CFBundleIdentifier</key>
	<string>{BUNDLE_IDENTIFIER}</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>{PLUGIN_NAME}</string>
	<key>CFBundlePackageType</key>
	<string>BNDL</string>
	<key>CFBundleShortVersionString</key>
	<string>{version}</string>
	<key>CFBundleSignature</key>
	<string>????</string>
	<key>CFBundleVersion</key>
	<string>{version}</string>
</dict>
</plist>
"#
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scratch;

    #[test]
    fn lays_out_vst3_bundles() {
        let dir = scratch("bundle");
        let library = dir.join("plugin.bin");
        fs::write(&library, "binary").unwrap();
        let bundle = |os: &str| dir.join(os).join("ZVID Capture.vst3");

        write_bundle(&library, &bundle("windows"), "windows", "x86_64", "0.1.0").unwrap();
        let windows = bundle("windows").join("Contents");
        assert_eq!(
            fs::read_to_string(windows.join("x86_64-win/ZVID Capture.vst3")).unwrap(),
            "binary"
        );
        assert!(!windows.join("Info.plist").exists());

        write_bundle(&library, &bundle("windows"), "windows", "aarch64", "0.1.0").unwrap();
        assert!(windows.join("arm64-win/ZVID Capture.vst3").exists());
        assert!(
            !windows.join("x86_64-win").exists(),
            "rebundling replaces the old bundle"
        );

        write_bundle(
            &library,
            &bundle("macos"),
            "macos",
            "aarch64",
            "0.1.0+c94f40e",
        )
        .unwrap();
        let macos = bundle("macos").join("Contents");
        assert!(macos.join("MacOS/ZVID Capture").exists());
        assert_eq!(
            fs::read_to_string(macos.join("PkgInfo")).unwrap(),
            "BNDL????"
        );
        let plist = fs::read_to_string(macos.join("Info.plist")).unwrap();
        assert!(plist.contains("<string>ZVID Capture</string>"));
        assert!(
            plist
                .contains("<key>CFBundleIdentifier</key>\n\t<string>cc.zvid.capture.vst3</string>")
        );
        assert!(plist.contains("<key>CFBundleVersion</key>\n\t<string>0.1.0+c94f40e</string>"));
        assert!(
            plist.contains(
                "<key>CFBundleShortVersionString</key>\n\t<string>0.1.0+c94f40e</string>"
            )
        );
        let module_info = fs::read_to_string(macos.join("Resources/moduleinfo.json")).unwrap();
        assert_eq!(
            module_info,
            zvid_vst3::moduleinfo::module_info("0.1.0+c94f40e")
        );

        assert!(write_bundle(&library, &bundle("haiku"), "haiku", "x86_64", "0.1.0").is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn lays_out_component_bundles() {
        let dir = scratch("component");
        let library = dir.join("plugin.bin");
        fs::write(&library, "binary").unwrap();
        let bundle = dir.join("ZVID Capture.component");
        fs::create_dir_all(bundle.join("Contents/Stale")).unwrap();

        write_component(&library, &bundle, "1.2.3").unwrap();

        let contents = bundle.join("Contents");
        assert!(
            !contents.join("Stale").exists(),
            "rebundling replaces the old bundle"
        );
        assert_eq!(
            fs::read_to_string(contents.join("MacOS/ZVID Capture")).unwrap(),
            "binary"
        );
        assert_eq!(
            fs::read_to_string(contents.join("PkgInfo")).unwrap(),
            "BNDL????"
        );
        let plist = fs::read_to_string(contents.join("Info.plist")).unwrap();
        assert!(plist.contains("<string>ZVIDCaptureAUFactory</string>"));
        assert!(plist.contains("<string>1.2.3</string>"));
        assert!(plist.contains("<integer>66051</integer>"));
        fs::remove_dir_all(dir).unwrap();
    }
}
