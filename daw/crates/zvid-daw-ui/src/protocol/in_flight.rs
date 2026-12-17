//! Tracking requests still being answered, so shutdown can wait for them.

use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use super::lock;

/// Counts requests still being answered so shutdown can wait for them.
#[derive(Default)]
pub(super) struct InFlight {
    count: Mutex<usize>,
    idle: Condvar,
}

impl InFlight {
    pub(super) fn enter(&self) {
        *lock(&self.count) += 1;
    }

    pub(super) fn leave(&self) {
        let mut count = lock(&self.count);
        *count -= 1;
        if *count == 0 {
            self.idle.notify_all();
        }
    }

    pub(super) fn wait_idle(&self, grace: Duration) {
        let deadline = Instant::now() + grace;
        let mut count = lock(&self.count);
        while *count > 0 {
            let now = Instant::now();
            if now >= deadline {
                return;
            }
            count = self
                .idle
                .wait_timeout(count, deadline - now)
                .unwrap_or_else(|error| error.into_inner())
                .0;
        }
    }
}
