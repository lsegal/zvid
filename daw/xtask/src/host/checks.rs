//! The checks each plugin format must pass in the host.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use zvid_daw_core::State;

use super::juce::{vst3_state, with_vst3_state};
use super::plist::{plist_state, plist_to_xml, with_plist_state};
use super::runner::Host;
use super::wav::{compare_signals, read_wav};
use super::{Format, read, run_quiet};

/// The shared state fixture, as hex of the JSON the plugin saves.
const FIXTURE_HEX: &str = include_str!("../../../fixtures/state/zvid-capture-v1.hex");

impl Host {
    /// Renders the test signal through `plugin` at `block_size` and checks
    /// that it comes back unchanged.
    pub(super) fn pass_through(
        &self,
        format: Format,
        plugin: &Path,
        input: &Path,
        signal: &[f32],
        block_size: u32,
    ) -> Result<(), String> {
        let name = format!("{}-{block_size}", format.name().to_lowercase());
        let output = self.work.join(format!("{name}.wav"));
        self.run(
            format,
            &name,
            &[
                "process".into(),
                format!("--plugin={}", plugin.display()),
                format!("--input={}", input.display()),
                format!("--output={}", output.display()),
                format!("--blockSize={block_size}"),
                "--overwrite".into(),
            ],
        )?;
        let rendered = read_wav(&read(&output)?)?;
        compare_signals(signal, &rendered)
    }

    /// Saves the state of a fresh instance through the host, checks it is
    /// the default state and returns the file the host saved it to.
    pub(super) fn save_default_state(
        &self,
        format: Format,
        plugin: &Path,
    ) -> Result<PathBuf, String> {
        let name = format!("{}-default-state", format.name().to_lowercase());
        let path = self.work.join(format!("{name}.bin"));
        self.run(
            format,
            &name,
            &[
                "state".into(),
                format!("--plugin={}", plugin.display()),
                format!("--output={}", path.display()),
                "--format=binary".into(),
                "--overwrite".into(),
            ],
        )?;
        let json = match format {
            Format::Vst3 => vst3_state(&read(&path)?)?,
            Format::Au => plist_state(&plist_to_xml(&path)?)?,
        };
        let expected = State::default().to_json();
        if json != expected.as_bytes() {
            return Err(format!(
                "a fresh instance saved {}, expected {expected}",
                String::from_utf8_lossy(&json)
            ));
        }
        Ok(path)
    }

    /// Puts the fixture state into the state the host `saved`, restores it
    /// into a fresh instance and checks the plugin read every take back.
    pub(super) fn restore_fixture(
        &self,
        format: Format,
        plugin: &Path,
        saved: &Path,
    ) -> Result<(), String> {
        let fixture = State::from_hex(FIXTURE_HEX).map_err(|error| error.to_string())?;
        let json = fixture.to_json();
        let name = format!("{}-fixture-state", format.name().to_lowercase());
        let path = self.work.join(format!("{name}.bin"));
        let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
        match format {
            Format::Vst3 => {
                let blob = with_vst3_state(&read(saved)?, json.as_bytes())?;
                fs::write(&path, blob).map_err(|error| io(&path, error))?;
            }
            Format::Au => {
                let xml = with_plist_state(&plist_to_xml(saved)?, json.as_bytes())?;
                let xml_path = self.work.join(format!("{name}.plist"));
                fs::write(&xml_path, xml).map_err(|error| io(&xml_path, error))?;
                // Hosts hand AU binary property lists, as JUCE saves them.
                run_quiet(
                    Command::new("plutil")
                        .args(["-convert", "binary1", "-o"])
                        .arg(&path)
                        .arg(&xml_path),
                    "converting the fixture state",
                )?;
            }
        }
        let lines = self.run(
            format,
            &name,
            &[
                "state".into(),
                format!("--plugin={}", plugin.display()),
                format!("--input={}", path.display()),
            ],
        )?;
        let expected = format!(
            "{}restored state: {}",
            format.log_prefix(),
            fixture.summary()
        );
        if lines.contains(&expected) {
            Ok(())
        } else {
            Err(format!(
                "the plugin did not log `{expected}`; it logged {lines:?}"
            ))
        }
    }
}
