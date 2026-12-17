//! Running the host binary and reading the plugin's log.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::time::{Duration, Instant};

use zvid_daw_core::LOG_ENV;

use super::Format;

/// How long one host run may take before it counts as hung.
const HOST_TIMEOUT: Duration = Duration::from_secs(60);

/// Plugin log lines that aren't errors, as the start and end of what
/// follows the `[zvid-…] ` prefix. Rendering faster than real time outruns
/// the control thread, so the transport ring drops snapshots by design.
const INFO_LINES: &[(&str, &str)] = &[
    ("restored state: ", ""),
    ("live companion: ", ""),
    ("dropped ", " transport snapshots"),
];


pub(super) struct Host {
    pub(super) binary: PathBuf,
    pub(super) work: PathBuf,
}

impl Host {
    /// Runs the host with `args`, failing on a non-zero exit, a crash, a
    /// timeout or a plugin error in the log, and returns the plugin's log
    /// lines. Output goes to `<name>.stdout` and `<name>.stderr`.
    pub(super) fn run(
        &self,
        format: Format,
        name: &str,
        args: &[String],
    ) -> Result<Vec<String>, String> {
        let io = |path: &Path, error: std::io::Error| format!("{}: {error}", path.display());
        let log = self.work.join(format!("{name}.log"));
        let stdout_path = self.work.join(format!("{name}.stdout"));
        let stderr_path = self.work.join(format!("{name}.stderr"));
        let stdout = fs::File::create(&stdout_path).map_err(|error| io(&stdout_path, error))?;
        let stderr = fs::File::create(&stderr_path).map_err(|error| io(&stderr_path, error))?;
        let child = Command::new(&self.binary)
            .args(args)
            .env(LOG_ENV, &log)
            .stdin(Stdio::null())
            .stdout(stdout)
            .stderr(stderr)
            .spawn()
            .map_err(|error| format!("could not run {}: {error}", self.binary.display()))?;
        let status = wait_for_host(child, &stderr_path)?;
        let lines = plugin_log_lines(&fs::read_to_string(&log).unwrap_or_default());
        if !status.success() {
            let stderr = fs::read_to_string(&stderr_path).unwrap_or_default();
            return Err(format!(
                "the host failed ({status}): {}{}",
                stderr.trim(),
                if lines.is_empty() {
                    String::new()
                } else {
                    format!("; plugin log: {lines:?}")
                }
            ));
        }
        let errors = plugin_errors(&lines, format);
        if !errors.is_empty() {
            return Err(format!("the plugin logged errors: {errors:?}"));
        }
        Ok(lines)
    }
}

/// Waits for the host `child` to exit, killing it once it has run longer
/// than [`HOST_TIMEOUT`]; its stderr goes to `stderr_path`.
fn wait_for_host(mut child: Child, stderr_path: &Path) -> Result<ExitStatus, String> {
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) if started.elapsed() > HOST_TIMEOUT => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!(
                    "the host timed out after {} s (see {})",
                    HOST_TIMEOUT.as_secs(),
                    stderr_path.display()
                ));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
            Err(error) => return Err(format!("waiting for the host: {error}")),
        }
    }
}

/// The format layers' lines in a `ZVID_DAW_LOG` file.
fn plugin_log_lines(log: &str) -> Vec<String> {
    log.lines()
        .filter(|line| line.starts_with("[zvid-vst3] ") || line.starts_with("[zvid-au] "))
        .map(str::to_string)
        .collect()
}

/// The `lines` that report problems: every format layer line other than
/// the expected [`INFO_LINES`] of `format`'s own layer.
fn plugin_errors(lines: &[String], format: Format) -> Vec<String> {
    lines
        .iter()
        .filter(|line| {
            let info = line.strip_prefix(format.log_prefix()).is_some_and(|rest| {
                INFO_LINES
                    .iter()
                    .any(|(start, end)| rest.starts_with(start) && rest.ends_with(end))
            });
            !info
        })
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flags_every_plugin_line_but_the_expected_ones() {
        let log = "\
[zvid-vst3] restored state: 2 takes, 900 bytes
[zvid-vst3] live companion: connected
[zvid-vst3] dropped 311 transport snapshots
[zvid-vst3] dropped the editor
[zvid-vst3] ignoring unreadable state: expected value
[zvid-au] restored state: 0 takes, 60 bytes
[zvid-capture] recording at 30 fps
";
        let lines = plugin_log_lines(log);
        assert_eq!(lines.len(), 6);
        assert_eq!(
            plugin_errors(&lines, Format::Vst3),
            [
                "[zvid-vst3] dropped the editor",
                "[zvid-vst3] ignoring unreadable state: expected value",
                "[zvid-au] restored state: 0 takes, 60 bytes"
            ]
        );
    }
}
