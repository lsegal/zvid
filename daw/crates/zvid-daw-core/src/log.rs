//! The format layers' diagnostic log, for their control threads only; never
//! call it from the audio thread.
//!
//! Lines go to stderr and, when [`LOG_ENV`] names a file, are appended to
//! that file too, since hosts such as Live don't show a plugin's stderr.

use std::fs::OpenOptions;
use std::io::Write;

use crate::LOG_ENV;

/// Writes `line` as `[tag] line` to stderr and the [`LOG_ENV`] file.
pub fn write_log_line(tag: &str, line: &str) {
    let line = format!("[{tag}] {line}\n");
    let _ = std::io::stderr().write_all(line.as_bytes());
    if let Some(path) = std::env::var_os(LOG_ENV)
        && let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path)
    {
        let _ = file.write_all(line.as_bytes());
    }
}
