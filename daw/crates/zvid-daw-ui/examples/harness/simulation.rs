//! The simulated preview, transport and Live companion.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use zvid_daw_ui::LiveInfo;
use zvid_daw_ui::mock::MockBackend;

/// Publishes preview frames at 15 fps and, when `auto_transport` is set,
/// plays the transport for 4 s and stops it for 2 s while armed. With
/// `live`, the Live companion connects, arms, and goes away in turn.
pub fn spawn_simulation(
    backend: Arc<MockBackend>,
    running: Arc<AtomicBool>,
    auto_transport: bool,
    live: bool,
) {
    std::thread::spawn(move || {
        let started = Instant::now();
        let mut armed_since: Option<Instant> = None;
        while running.load(Ordering::Acquire) {
            backend.publish_frame();
            if live {
                backend.set_live(match started.elapsed().as_secs() / 4 % 3 {
                    0 => None,
                    1 => Some(LiveInfo {
                        record_armed: false,
                    }),
                    _ => Some(LiveInfo { record_armed: true }),
                });
            }
            if auto_transport {
                armed_since = match (backend.is_armed(), armed_since) {
                    (true, None) => Some(Instant::now()),
                    (true, since) => since,
                    (false, _) => None,
                };
                if let Some(since) = armed_since {
                    let phase = since.elapsed().as_secs_f64() % 6.0;
                    backend.set_playing((1.0..5.0).contains(&phase));
                }
            }
            std::thread::sleep(Duration::from_millis(66));
        }
    });
}
