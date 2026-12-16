//! Diagnostic log for the control thread. Never called from `process()`.
//!
//! Lines go to stderr and, when [`LOG_ENV`] names a file, are appended to
//! that file too, since hosts such as Live don't show a plugin's stderr.

pub use zvid_daw_core::LOG_ENV;

pub fn log(line: &str) {
    zvid_daw_core::log::write_log_line("zvid-vst3", line);
}
