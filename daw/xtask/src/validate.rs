//! `cargo xtask validate`: runs pluginval against the bundles.

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Command;

use zvid_daw_core::PLUGIN_NAME;

use crate::pluginval::fetch_pluginval;
use crate::{daw_root, run, target_dir};

/// pluginval strictness `cargo xtask validate` and CI use: the highest
/// level, which adds parameter fuzzing and longer runs to level 5's host
/// compatibility bar. Don't lower it to get a green build.
const PLUGINVAL_STRICTNESS: u8 = 10;

const _: () = assert!(
    PLUGINVAL_STRICTNESS >= 5,
    "5 is pluginval's host compatibility bar"
);

/// What `cargo xtask validate` runs pluginval on, and how.
#[derive(Debug, PartialEq)]
struct Validation {
    strictness: u8,
    skip_gui_tests: bool,
    bundles: Vec<PathBuf>,
}

fn validation_options(flags: &[String]) -> Result<Validation, String> {
    let mut options = Validation {
        strictness: PLUGINVAL_STRICTNESS,
        skip_gui_tests: false,
        bundles: Vec::new(),
    };
    let mut flags = flags.iter();
    while let Some(flag) = flags.next() {
        match flag.as_str() {
            "--strictness-level" => {
                options.strictness = flags
                    .next()
                    .and_then(|level| level.parse().ok())
                    .filter(|level| (1..=10).contains(level))
                    .ok_or("--strictness-level takes a level from 1 to 10")?;
            }
            "--skip-gui-tests" => options.skip_gui_tests = true,
            flag if flag.starts_with("--") => return Err(format!("unknown flag {flag}")),
            bundle => options.bundles.push(PathBuf::from(bundle)),
        }
    }
    Ok(options)
}

/// The bundles `cargo xtask validate` checks when none are named.
fn default_validation_bundles(target: &Path, home: Option<PathBuf>) -> Vec<PathBuf> {
    let mut bundles = vec![target.join("bundle").join(format!("{PLUGIN_NAME}.vst3"))];
    if cfg!(target_os = "macos")
        && let Some(home) = home
    {
        bundles.push(
            home.join("Library/Audio/Plug-Ins/Components")
                .join(format!("{PLUGIN_NAME}.component")),
        );
    }
    bundles
}

/// Runs pluginval against each bundle, and fails if any fails.
pub(crate) fn validate(flags: &[String]) -> Result<(), String> {
    let mut options = validation_options(flags)?;
    let target = target_dir(&daw_root());
    if options.bundles.is_empty() {
        let home = std::env::var_os("HOME").map(PathBuf::from);
        options.bundles = default_validation_bundles(&target, home);
    }
    for bundle in &options.bundles {
        if !bundle.exists() {
            let hint = if bundle.extension().is_some_and(|ext| ext == "component") {
                "run `cargo xtask bundle` and copy target/bundle/ZVID Capture.component there"
            } else {
                "run `cargo xtask bundle` first"
            };
            return Err(format!("{} is missing; {hint}", bundle.display()));
        }
    }
    let pluginval = fetch_pluginval(&target)?;
    let mut failed = Vec::new();
    for bundle in &options.bundles {
        println!(
            "validating {} at strictness level {}",
            bundle.display(),
            options.strictness
        );
        let args = pluginval_args(options.strictness, options.skip_gui_tests, bundle);
        let what = format!("pluginval on {}", bundle.display());
        if let Err(problem) = run(Command::new(&pluginval).args(args), &what) {
            eprintln!("error: {problem}");
            failed.push(bundle.display().to_string());
        }
    }
    if failed.is_empty() {
        Ok(())
    } else {
        Err(format!("pluginval failed on {}", failed.join(", ")))
    }
}

fn pluginval_args(strictness: u8, skip_gui_tests: bool, bundle: &Path) -> Vec<OsString> {
    let mut args: Vec<OsString> = vec!["--strictness-level".into(), strictness.to_string().into()];
    if skip_gui_tests {
        args.push("--skip-gui-tests".into());
    }
    args.push("--validate".into());
    args.push(bundle.into());
    args
}

#[cfg(test)]
mod tests {
    use super::*;

    fn strings(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| arg.to_string()).collect()
    }

    #[test]
    fn parses_validation_flags() {
        assert_eq!(
            validation_options(&[]).unwrap(),
            Validation {
                strictness: PLUGINVAL_STRICTNESS,
                skip_gui_tests: false,
                bundles: Vec::new(),
            }
        );
        assert_eq!(
            validation_options(&strings(&[
                "--strictness-level",
                "7",
                "--skip-gui-tests",
                "a.vst3",
                "b.component",
            ]))
            .unwrap(),
            Validation {
                strictness: 7,
                skip_gui_tests: true,
                bundles: vec!["a.vst3".into(), "b.component".into()],
            }
        );
        for bad in [
            &["--strictness-level"][..],
            &["--strictness-level", "0"],
            &["--strictness-level", "11"],
            &["--release"],
        ] {
            assert!(validation_options(&strings(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn validates_at_least_at_the_host_compatibility_level() {
        let args = pluginval_args(PLUGINVAL_STRICTNESS, false, Path::new("x.vst3"));
        assert_eq!(args, ["--strictness-level", "10", "--validate", "x.vst3"]);
        let args = pluginval_args(5, true, Path::new("x.vst3"));
        assert_eq!(
            args,
            [
                "--strictness-level",
                "5",
                "--skip-gui-tests",
                "--validate",
                "x.vst3"
            ]
        );
    }

    #[test]
    fn validates_the_vst3_and_the_installed_component_by_default() {
        let bundles = default_validation_bundles(Path::new("/t"), Some("/home/me".into()));
        assert_eq!(bundles[0], Path::new("/t/bundle/ZVID Capture.vst3"));
        if cfg!(target_os = "macos") {
            assert_eq!(
                bundles[1],
                Path::new("/home/me/Library/Audio/Plug-Ins/Components/ZVID Capture.component")
            );
        } else {
            assert_eq!(bundles.len(), 1);
        }
    }
}
