//! The `IEditController` vtable. The controller shares the component's
//! state and has no parameters, only the editor view.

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

use super::vtables::{initialize, terminate, unknown};
use super::{AUDIO_TAP_FRAMES, AudioThread, COMPONENT, CONTROL_INTERVAL, CONTROLLER, Component, Control, ControlInputs, Lifecycle, MAX_STATE_BYTES, PROCESSOR, REQUIREMENTS, STREAM_CHUNK, TRANSPORT_CAPACITY, lock, this};

pub(super) static CONTROLLER_VTBL: IEditControllerVtbl = IEditControllerVtbl {
    unknown: unknown::<CONTROLLER>(),
    initialize: initialize::<CONTROLLER>,
    terminate: terminate::<CONTROLLER>,
    set_component_state: controller_ignore_stream,
    set_state: controller_ignore_stream,
    get_state: controller_ignore_stream,
    get_parameter_count: controller_get_parameter_count,
    get_parameter_info: controller_get_parameter_info,
    get_param_string_by_value: controller_get_param_string_by_value,
    get_param_value_by_string: controller_get_param_value_by_string,
    normalized_param_to_plain: controller_convert_param,
    plain_param_to_normalized: controller_convert_param,
    get_param_normalized: controller_get_param_normalized,
    set_param_normalized: controller_set_param_normalized,
    set_component_handler: controller_set_component_handler,
    create_view: controller_create_view,
};

/// The controller shares the component's state and has none of its own.
unsafe extern "system" fn controller_ignore_stream(
    _this: *mut c_void,
    _stream: *mut c_void,
) -> TResult {
    OK
}

unsafe extern "system" fn controller_get_parameter_count(_this: *mut c_void) -> i32 {
    0
}

unsafe extern "system" fn controller_get_parameter_info(
    _this: *mut c_void,
    _index: i32,
    _info: *mut c_void,
) -> TResult {
    INVALID_ARGUMENT
}

unsafe extern "system" fn controller_get_param_string_by_value(
    _this: *mut c_void,
    _id: u32,
    _value: f64,
    _string: *mut u16,
) -> TResult {
    INVALID_ARGUMENT
}

unsafe extern "system" fn controller_get_param_value_by_string(
    _this: *mut c_void,
    _id: u32,
    _string: *mut u16,
    _value: *mut f64,
) -> TResult {
    INVALID_ARGUMENT
}

unsafe extern "system" fn controller_convert_param(
    _this: *mut c_void,
    _id: u32,
    value: f64,
) -> f64 {
    value
}

unsafe extern "system" fn controller_get_param_normalized(_this: *mut c_void, _id: u32) -> f64 {
    0.0
}

unsafe extern "system" fn controller_set_param_normalized(
    _this: *mut c_void,
    _id: u32,
    _value: f64,
) -> TResult {
    INVALID_ARGUMENT
}

unsafe extern "system" fn controller_set_component_handler(
    this_: *mut c_void,
    handler: *mut c_void,
) -> TResult {
    unsafe { this::<CONTROLLER>(this_).set_component_handler(handler) }
}

unsafe extern "system" fn controller_create_view(
    this_: *mut c_void,
    name: FIDString,
) -> *mut c_void {
    if unsafe { fid_eq(name, VIEW_EDITOR) } {
        View::create(unsafe { this::<CONTROLLER>(this_) }.backend()).cast()
    } else {
        ptr::null_mut()
    }
}
