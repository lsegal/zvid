//! The control thread: drains the transport ring and the capture
//! commands into the take log, and polls the Live companion.

use std::cell::UnsafeCell;
use std::ffi::c_void;
use std::mem::offset_of;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering, fence};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use zvid_daw_core::{
    AudioTap, Command, Consumer, ProcessSnapshot, Producer, RecordRoot, SharedLiveStatus, State,
    TakeChange, TakeFeed, TapWriter, TransportFollower, audio_tap, clock, ring,
};

use zvid_daw_ui::{Backend, HostLink, LiveControl, instance_backend};

use crate::CLASS_ID;
use crate::abi::result::{FALSE, INVALID_ARGUMENT, NO_INTERFACE, NOT_IMPLEMENTED, OK};
use crate::abi::*;
use crate::log::log;
use crate::transport::snapshot;
use crate::view::View;

use super::{AUDIO_TAP_FRAMES, AudioThread, COMPONENT, CONTROL_INTERVAL, CONTROLLER, Component, Control, ControlInputs, Lifecycle, MAX_STATE_BYTES, PROCESSOR, REQUIREMENTS, STREAM_CHUNK, TRANSPORT_CAPACITY, lock, this};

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
