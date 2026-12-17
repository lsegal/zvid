//! The control thread: drains the transport ring and the capture
//! commands into the take log, and polls the Live companion.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self};
use std::time::Instant;

use zvid_daw_core::{SharedLiveStatus, State, TakeFeed, TransportFollower};

use zvid_daw_ui::LiveControl;

use crate::log::log;

use super::host_handler::HostHandler;
use super::{CONTROL_INTERVAL, Component, Control, ControlInputs, Lifecycle};

/// Starts the control thread for the component at address `component`,
/// which must stop and join it before it is freed.
pub(super) fn start_control(
    component: usize,
    mut inputs: ControlInputs,
    state: Arc<Mutex<State>>,
    takes: TakeFeed,
    shared: SharedLiveStatus,
    handler: Arc<HostHandler>,
) -> Option<Control> {
    let stop = Arc::new(AtomicBool::new(false));
    let stopping = Arc::clone(&stop);
    let spawned = thread::Builder::new()
        .name("zvid-vst3-control".to_string())
        .spawn(move || {
            let mut follower = TransportFollower::with_feed(takes);
            let mut live = LiveControl::connect(shared.clone())
                .inspect_err(|error| log(&format!("could not open the Live link: {error}")))
                .ok();
            // SAFETY: the component stops and joins this thread before it is
            // freed, so it outlives every use here.
            let backend = || unsafe { &*(component as *const Component) }.backend();
            loop {
                let stopping = stopping.load(Ordering::Acquire);
                if follower.drain(&mut inputs.transport, &inputs.commands, &state, log) {
                    handler.state_changed();
                }
                if let Some(live) = &mut live {
                    live.poll(Instant::now(), backend, log);
                }
                if stopping {
                    // Nothing polls the companion until the next start.
                    shared.set(None);
                    return inputs;
                }
                thread::park_timeout(CONTROL_INTERVAL);
            }
        });
    match spawned {
        Ok(thread) => Some(Control { stop, thread }),
        Err(error) => {
            log(&format!("could not start the control thread: {error}"));
            None
        }
    }
}

pub(super) fn stop_control(lifecycle: &mut Lifecycle) {
    let Some(control) = lifecycle.control.take() else {
        return;
    };
    control.stop.store(true, Ordering::Release);
    control.thread.thread().unpark();
    match control.thread.join() {
        Ok(inputs) => lifecycle.inputs = Some(inputs),
        Err(_) => log("the control thread panicked"),
    }
}
