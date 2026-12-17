//! Host integration tests: `cargo xtask fetch-test-host` and `cargo xtask
//! host-test`.
//!
//! They load the real bundles in [Plugalyzer], an open-source JUCE-based CLI
//! plugin host, pinned below by version and checksum and downloaded as a
//! prebuilt release rather than built. Each format (VST3 everywhere, AU on
//! macOS) must pass a deterministic test signal through sample for sample at
//! several block sizes, and must round-trip its state through the host: the
//! default state a fresh instance saves, and the shared fixture restored into
//! another fresh instance. A host error, crash or timeout, or a
//! `[zvid-vst3]`/`[zvid-au]` line in [`LOG_ENV`](zvid_daw_core::LOG_ENV) other than the expected
//! ones, fails the run.
//!
//! [Plugalyzer]: https://github.com/CrushedPixel/Plugalyzer

mod checks;
mod fetch;
mod juce;
mod plist;
mod runner;
mod wav;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use zvid_daw_core::PLUGIN_NAME;

use fetch::HOST_VERSION;
pub use fetch::{fetch_test_host, sha256_hex};
use runner::Host;
use wav::{test_signal, write_wav};

/// Block sizes the pass-through checks render at; each divides the test
/// signal's length.
const BLOCK_SIZES: &[u32] = &[64, 512, 1024];

/// Plugin format under test.
#[derive(Clone, Copy)]
enum Format {
    Vst3,
    Au,
}

impl Format {
    fn name(self) -> &'static str {
        match self {
            Format::Vst3 => "VST3",
            Format::Au => "AU",
        }
    }

    /// Prefix the format layer puts on its log lines.
    fn log_prefix(self) -> &'static str {
        match self {
            Format::Vst3 => "[zvid-vst3] ",
            Format::Au => "[zvid-au] ",
        }
    }
}

/// Runs the host tests against `vst3` and, when given, the `.component`
/// bundle `component`, printing each check as it passes. Fails listing
/// every check that didn't.
pub fn host_test(target: &Path, vst3: &Path, component: Option<&Path>) -> Result<(), String> {
    let host = fetch_test_host(target)?;
    println!("host: Plugalyzer {HOST_VERSION} ({})", host.display());
    let work = target.join("host-test");
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    if work.exists() {
        fs::remove_dir_all(&work).map_err(|error| io(&work, error))?;
    }
    fs::create_dir_all(&work).map_err(|error| io(&work, error))?;
    let signal = test_signal();
    let input = work.join("input.wav");
    fs::write(&input, write_wav(&signal)).map_err(|error| io(&input, error))?;

    let mut plugins = vec![(Format::Vst3, vst3.to_path_buf())];
    if let Some(component) = component {
        plugins.push((Format::Au, install_component(component)?));
    }
    let host = Host { binary: host, work };
    let mut failures = Vec::new();
    for (format, plugin) in &plugins {
        for &block_size in BLOCK_SIZES {
            let check = format!(
                "{} pass-through at {block_size}-sample blocks",
                format.name()
            );
            report(
                &check,
                host.pass_through(*format, plugin, &input, &signal, block_size),
                &mut failures,
            );
        }
        let check = format!("{} default state", format.name());
        let saved = host.save_default_state(*format, plugin);
        report(
            &check,
            saved.as_ref().map(|_| ()).map_err(String::clone),
            &mut failures,
        );
        if let Ok(saved) = saved {
            let check = format!("{} state round trip", format.name());
            report(
                &check,
                host.restore_fixture(*format, plugin, &saved),
                &mut failures,
            );
        }
    }
    if failures.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{} host test(s) failed:\n  {}",
            failures.len(),
            failures.join("\n  ")
        ))
    }
}

fn report(check: &str, result: Result<(), String>, failures: &mut Vec<String>) {
    match result {
        Ok(()) => println!("ok: {check}"),
        Err(error) => {
            println!("FAILED: {check}: {error}");
            failures.push(format!("{check}: {error}"));
        }
    }
}

/// Installs the `.component` bundle for the current user, where the
/// AudioComponent registry finds it, and returns the installed path.
fn install_component(component: &Path) -> Result<PathBuf, String> {
    let home = std::env::var_os("HOME").ok_or("HOME is not set")?;
    let components = PathBuf::from(home).join("Library/Audio/Plug-Ins/Components");
    let installed = components.join(format!("{PLUGIN_NAME}.component"));
    let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
    fs::create_dir_all(&components).map_err(|error| io(&components, error))?;
    if installed.exists() {
        fs::remove_dir_all(&installed).map_err(|error| io(&installed, error))?;
    }
    // ditto keeps the bundle's signature intact.
    run_quiet(
        Command::new("ditto").arg(component).arg(&installed),
        &format!("installing {}", component.display()),
    )?;
    // The registrar caches the component list; restarting it rescans.
    let _ = Command::new("killall")
        .args(["-9", "AudioComponentRegistrar"])
        .stderr(Stdio::null())
        .status();
    println!("installed {}", installed.display());
    Ok(installed)
}

fn read(path: &Path) -> Result<Vec<u8>, String> {
    fs::read(path).map_err(|error| format!("{}: {error}", path.display()))
}

/// Runs `command`, keeping its output unless it fails.
fn run_quiet(command: &mut Command, what: &str) -> Result<(), String> {
    let program = command.get_program().to_string_lossy().into_owned();
    let output = command
        .output()
        .map_err(|error| format!("{what}: could not run {program}: {error}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!(
            "{what} failed ({}): {}",
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}
