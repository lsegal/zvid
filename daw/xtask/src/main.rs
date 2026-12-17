//! Workspace tasks, run with `cargo xtask <task>`.
//!
//! - `check`: fails when C/C++/Objective-C++ sources appear under `/daw`, or
//!   when the zvidlib version drifts from `app/export-bridge` or either takes
//!   zvidlib from anywhere but crates.io.
//! - `bundle [--release] [--installer] [--app <path>]`: builds the plugin and
//!   lays it out as `target/bundle/ZVID Capture.vst3`, plus, on macOS,
//!   `target/bundle/ZVID Capture.component`. `--release` stamps the version
//!   with the commit, refuses to embed the placeholder UI and, on macOS,
//!   builds for Apple silicon (`aarch64-apple-darwin`) only, since Intel
//!   Macs aren't supported. macOS bundles are ad-hoc signed, or, for a
//!   release build with `ZVID_CODESIGN_IDENTITY` set, signed with that
//!   Developer ID identity and the hardened runtime. The Live companion Remote Script goes to
//!   `target/bundle/live-remote-script/ZVID_Capture`, and into each bundle's
//!   `Contents/Resources/ZVID_Capture` for the editor's install button.
//!   `--app` optionally copies the desktop app built by `tauri build`
//!   (`zvid.app` on macOS, signed like the bundles; the `.exe` on Windows) to
//!   `target/bundle`. `--installer` (with `--release`) also writes an
//!   installer for the plugin, and the app when `--app` is given, to
//!   `target/installer`: a
//!   `.pkg` on macOS, signed with `ZVID_INSTALLER_IDENTITY` and notarized and
//!   stapled when notary credentials are set (see [`notary::notary_args`]), or an
//!   Inno Setup `.exe` on Windows.
//! - `check-live [<Live.app>]` (macOS): checks that Live, by default the
//!   newest `/Applications/Ableton Live 12*.app`, has the camera usage string
//!   and entitlements in-process capture needs.
//! - `install-live-script [--user-library <path>]`: copies the Live companion
//!   Remote Script into `<User Library>/Remote Scripts/ZVID_Capture`,
//!   replacing any older copy. The User Library defaults to Live's own
//!   default location for the OS.
//! - `validate [--strictness-level <1-10>] [--skip-gui-tests] [<bundle>...]`:
//!   runs [pluginval](https://github.com/Tracktion/pluginval) against the
//!   bundles, by default `target/bundle/ZVID Capture.vst3` and, on macOS,
//!   the `.component` installed in `~/Library/Audio/Plug-Ins/Components`
//!   (Audio Units must be installed to load). pluginval is a prebuilt
//!   release, downloaded once to `target/tools` and checked against a
//!   pinned SHA-256; nothing is compiled.
//! - `fetch-test-host`: downloads the pinned, checksummed CLI plugin host the
//!   host tests run in to `target/test-host` and prints its path.
//! - `host-test [--bundles <dir>]`: bundles the plugin and runs the host
//!   integration tests in [`host`] against the `.vst3` and, on macOS, the
//!   `.component`. `--bundles` tests the bundles already in `<dir>`, such as
//!   release ones in `target/bundle`, instead of building debug ones.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

mod build;
mod bundle;
mod check;
mod host;
mod installer_macos;
mod installer_windows;
mod layout;
mod live;
mod live_script;
mod notary;
mod pluginval;
mod sign;
mod validate;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (task, flags) = match args.split_first() {
        Some((task, flags)) => (task.as_str(), flags),
        None => ("", &[][..]),
    };
    let print_path = |path: PathBuf| println!("{}", path.display());
    match task {
        "check" => match check::check(&daw_root()) {
            Ok(()) => ExitCode::SUCCESS,
            Err(problems) => {
                for problem in problems {
                    eprintln!("error: {problem}");
                }
                ExitCode::FAILURE
            }
        },
        "bundle" => finish(bundle_task(flags), |paths| {
            paths.into_iter().for_each(print_path)
        }),
        "install-live-script" => finish(live_script::install_live_script(flags), print_path),
        "check-live" => finish(live::check_live(flags.first().map(PathBuf::from)), |app| {
            println!("{} can host ZVID Capture's camera capture", app.display())
        }),
        "validate" => finish(validate::validate(flags), drop),
        "fetch-test-host" => finish(host::fetch_test_host(&target_dir(&daw_root())), print_path),
        "host-test" => finish(bundle::host_test(flags), drop),
        _ => {
            eprintln!(
                "usage: cargo xtask check \
                 | cargo xtask bundle [--release] [--installer] [--app <path>] \
                 | cargo xtask validate [--strictness-level <1-10>] [--skip-gui-tests] [<bundle>...] \
                 | cargo xtask install-live-script [--user-library <path>] \
                 | cargo xtask check-live [<Live.app>] \
                 | cargo xtask fetch-test-host \
                 | cargo xtask host-test [--bundles <dir>]"
            );
            ExitCode::FAILURE
        }
    }
}

/// Reports a task's `result`: its output through `report` on success, else
/// the error on stderr.
fn finish<T>(result: Result<T, String>, report: impl FnOnce(T)) -> ExitCode {
    match result {
        Ok(value) => {
            report(value);
            ExitCode::SUCCESS
        }
        Err(problem) => {
            eprintln!("error: {problem}");
            ExitCode::FAILURE
        }
    }
}

/// `cargo xtask bundle` with its command-line `flags`.
fn bundle_task(flags: &[String]) -> Result<Vec<PathBuf>, String> {
    let release = flags.iter().any(|arg| arg == "--release");
    let installer = flags.iter().any(|arg| arg == "--installer");
    let app = match flags.iter().position(|arg| arg == "--app") {
        Some(index) => Some(
            flags
                .get(index + 1)
                .map(PathBuf::from)
                .ok_or("--app needs the path of the built desktop app")?,
        ),
        None => None,
    };
    bundle::bundle(release, installer, app.as_deref())
}

fn daw_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("xtask lives inside /daw")
        .to_path_buf()
}

/// Cargo's target directory: `CARGO_TARGET_DIR`, else `daw/target`.
fn target_dir(daw: &Path) -> PathBuf {
    std::env::var_os("CARGO_TARGET_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| daw.join("target"))
}

/// Runs `command`, failing with `what` when it can't start or exits
/// unsuccessfully.
fn run(command: &mut Command, what: &str) -> Result<(), String> {
    let program = command.get_program().to_string_lossy().into_owned();
    let status = command
        .status()
        .map_err(|error| format!("{what}: could not run {program}: {error}"))?;
    if status.success() {
        Ok(())
    } else {
        Err(format!("{what} failed ({status})"))
    }
}

/// A fresh, empty scratch directory for a test.
#[cfg(test)]
fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("zvid-xtask-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}
