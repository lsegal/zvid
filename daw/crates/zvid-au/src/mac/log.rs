//! Diagnostic log for the control thread. Never called from render.
//!
//! Lines go to stderr and, when [`zvid_daw_core::LOG_ENV`] names a file, are
//! appended to that file too, since hosts such as Live don't show a plugin's
//! stderr.

pub fn log(line: &str) {
    zvid_daw_core::log::write_log_line("zvid-au", line);
}
