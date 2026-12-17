//! The host's `IComponentHandler`, which the control thread tells when a
//! take changes the state.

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

/// The host's `IComponentHandler`, shared with the control thread so it can
/// tell the host when a take changes the state.
#[derive(Default)]
pub(super) struct HostHandler(Mutex<HandlerPtr>);

struct HandlerPtr(*mut c_void);

impl Default for HandlerPtr {
    fn default() -> Self {
        Self(ptr::null_mut())
    }
}

// SAFETY: the pointer is a reference-counted host object, and this crate
// only calls it under `HostHandler`'s lock or through its own reference.
unsafe impl Send for HandlerPtr {}

impl HostHandler {
    /// Holds a reference to `handler`, or to nothing when it is null, in
    /// place of the current one.
    ///
    /// # Safety
    /// `handler` must be null or a live `IComponentHandler`.
    pub(super) unsafe fn set(&self, handler: *mut c_void) {
        let old = {
            let mut current = lock(&self.0);
            if !handler.is_null() {
                unsafe { (vtbl::<FUnknownVtbl>(handler).add_ref)(handler) };
            }
            std::mem::replace(&mut current.0, handler)
        };
        if !old.is_null() {
            unsafe { (vtbl::<FUnknownVtbl>(old).release)(old) };
        }
    }

    /// Tells the host the state changed so it marks the project as
    /// modified: `IComponentHandler2::setDirty` when the host has it,
    /// otherwise `restartComponent(kParamValuesChanged)`.
    pub(super) fn state_changed(&self) {
        // Query under the lock, which takes a reference, and call the host
        // without it.
        let (dirty, restart) = {
            let current = lock(&self.0);
            if current.0.is_null() {
                return;
            }
            unsafe {
                match query_host(current.0, &ICOMPONENT_HANDLER2_IID) {
                    Some(handler) => (Some(handler), None),
                    None => (None, query_host(current.0, &ICOMPONENT_HANDLER_IID)),
                }
            }
        };
        unsafe {
            if let Some(handler) = dirty {
                (vtbl::<IComponentHandler2Vtbl>(handler).set_dirty)(handler, 1);
                (vtbl::<FUnknownVtbl>(handler).release)(handler);
            } else if let Some(handler) = restart {
                (vtbl::<IComponentHandlerVtbl>(handler).restart_component)(
                    handler,
                    restart::PARAM_VALUES_CHANGED,
                );
                (vtbl::<FUnknownVtbl>(handler).release)(handler);
            } else {
                log("the host's component handler can't be told the state changed");
            }
        }
    }
}

/// `object`'s `iid` interface, holding a reference, if it has one.
///
/// # Safety
/// `object` must be a live COM object.
unsafe fn query_host(object: *mut c_void, iid: &Tuid) -> Option<*mut c_void> {
    let mut out = ptr::null_mut();
    let result = unsafe { (vtbl::<FUnknownVtbl>(object).query_interface)(object, iid, &mut out) };
    (result == OK && !out.is_null()).then_some(out)
}
