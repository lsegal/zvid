//! Vtable thunks. Each receives the interface pointer the host holds and
//! finds the component from the interface's field offset.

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

unsafe extern "system" fn query_interface<const OFFSET: usize>(
    this_: *mut c_void,
    iid: *const Tuid,
    obj: *mut *mut c_void,
) -> TResult {
    unsafe { this::<OFFSET>(this_).query_interface(iid, obj) }
}

unsafe extern "system" fn add_ref<const OFFSET: usize>(this_: *mut c_void) -> u32 {
    unsafe { this::<OFFSET>(this_).add_ref() }
}

unsafe extern "system" fn release<const OFFSET: usize>(this_: *mut c_void) -> u32 {
    unsafe { Component::release(this::<OFFSET>(this_)) }
}

pub(super) const fn unknown<const OFFSET: usize>() -> FUnknownVtbl {
    FUnknownVtbl {
        query_interface: query_interface::<OFFSET>,
        add_ref: add_ref::<OFFSET>,
        release: release::<OFFSET>,
    }
}

pub(super) unsafe extern "system" fn initialize<const OFFSET: usize>(
    this_: *mut c_void,
    _context: *mut c_void,
) -> TResult {
    unsafe { this::<OFFSET>(this_).initialize() }
}

pub(super) unsafe extern "system" fn terminate<const OFFSET: usize>(this_: *mut c_void) -> TResult {
    unsafe { this::<OFFSET>(this_).terminate() }
}

pub(super) static COMPONENT_VTBL: IComponentVtbl = IComponentVtbl {
    unknown: unknown::<COMPONENT>(),
    initialize: initialize::<COMPONENT>,
    terminate: terminate::<COMPONENT>,
    get_controller_class_id: component_get_controller_class_id,
    set_io_mode: component_set_io_mode,
    get_bus_count: component_get_bus_count,
    get_bus_info: component_get_bus_info,
    get_routing_info: component_get_routing_info,
    activate_bus: component_activate_bus,
    set_active: component_set_active,
    set_state: component_set_state,
    get_state: component_get_state,
};

unsafe extern "system" fn component_get_controller_class_id(
    _this: *mut c_void,
    class_id: *mut Tuid,
) -> TResult {
    if class_id.is_null() {
        return INVALID_ARGUMENT;
    }
    unsafe { class_id.write_unaligned(CLASS_ID) };
    OK
}

unsafe extern "system" fn component_set_io_mode(_this: *mut c_void, _mode: i32) -> TResult {
    OK
}

unsafe extern "system" fn component_get_bus_count(
    _this: *mut c_void,
    media: i32,
    _dir: i32,
) -> i32 {
    Component::bus_count(media)
}

unsafe extern "system" fn component_get_bus_info(
    _this: *mut c_void,
    media: i32,
    dir: i32,
    index: i32,
    bus: *mut BusInfo,
) -> TResult {
    unsafe { Component::bus_info(media, dir, index, bus) }
}

unsafe extern "system" fn component_get_routing_info(
    _this: *mut c_void,
    _input: *mut RoutingInfo,
    _output: *mut RoutingInfo,
) -> TResult {
    NOT_IMPLEMENTED
}

unsafe extern "system" fn component_activate_bus(
    _this: *mut c_void,
    media: i32,
    _dir: i32,
    index: i32,
    _state: TBool,
) -> TResult {
    if media == MEDIA_AUDIO && index == 0 {
        OK
    } else {
        INVALID_ARGUMENT
    }
}

unsafe extern "system" fn component_set_active(_this: *mut c_void, _state: TBool) -> TResult {
    OK
}

unsafe extern "system" fn component_set_state(this_: *mut c_void, stream: *mut c_void) -> TResult {
    unsafe { this::<COMPONENT>(this_).set_state(stream) }
}

unsafe extern "system" fn component_get_state(this_: *mut c_void, stream: *mut c_void) -> TResult {
    unsafe { this::<COMPONENT>(this_).get_state(stream) }
}

pub(super) static PROCESSOR_VTBL: IAudioProcessorVtbl = IAudioProcessorVtbl {
    unknown: unknown::<PROCESSOR>(),
    set_bus_arrangements: processor_set_bus_arrangements,
    get_bus_arrangement: processor_get_bus_arrangement,
    can_process_sample_size: processor_can_process_sample_size,
    get_latency_samples: processor_zero_samples,
    setup_processing: processor_setup_processing,
    set_processing: processor_set_processing,
    process: processor_process,
    get_tail_samples: processor_zero_samples,
};

unsafe extern "system" fn processor_set_bus_arrangements(
    _this: *mut c_void,
    inputs: *mut SpeakerArrangement,
    num_inputs: i32,
    outputs: *mut SpeakerArrangement,
    num_outputs: i32,
) -> TResult {
    let stereo = |arrangements: *mut SpeakerArrangement, count: i32| {
        count == 1 && unsafe { arrangements.as_ref() } == Some(&STEREO)
    };
    if stereo(inputs, num_inputs) && stereo(outputs, num_outputs) {
        OK
    } else {
        FALSE
    }
}

unsafe extern "system" fn processor_get_bus_arrangement(
    _this: *mut c_void,
    dir: i32,
    index: i32,
    arrangement: *mut SpeakerArrangement,
) -> TResult {
    if arrangement.is_null() || index != 0 || !matches!(dir, DIRECTION_INPUT | DIRECTION_OUTPUT) {
        return INVALID_ARGUMENT;
    }
    unsafe { *arrangement = STEREO };
    OK
}

unsafe extern "system" fn processor_can_process_sample_size(
    _this: *mut c_void,
    size: i32,
) -> TResult {
    if size == SAMPLE_32 { OK } else { FALSE }
}

unsafe extern "system" fn processor_zero_samples(_this: *mut c_void) -> u32 {
    0
}

unsafe extern "system" fn processor_setup_processing(
    this_: *mut c_void,
    setup: *mut ProcessSetup,
) -> TResult {
    match unsafe { setup.as_ref() } {
        Some(setup) if setup.symbolic_sample_size == SAMPLE_32 => {
            let component = unsafe { this::<PROCESSOR>(this_) };
            component
                .sample_rate
                .store(setup.sample_rate.to_bits(), Ordering::Relaxed);
            OK
        }
        Some(_) => FALSE,
        None => INVALID_ARGUMENT,
    }
}

unsafe extern "system" fn processor_set_processing(_this: *mut c_void, _state: TBool) -> TResult {
    OK
}

unsafe extern "system" fn processor_process(this_: *mut c_void, data: *mut ProcessData) -> TResult {
    unsafe { this::<PROCESSOR>(this_).process(data) }
}

pub(super) static REQUIREMENTS_VTBL: IProcessContextRequirementsVtbl = IProcessContextRequirementsVtbl {
    unknown: unknown::<REQUIREMENTS>(),
    get_process_context_requirements: requirements_get,
};

unsafe extern "system" fn requirements_get(_this: *mut c_void) -> u32 {
    requirements::SYSTEM_TIME
        | requirements::PROJECT_TIME_MUSIC
        | requirements::CYCLE_MUSIC
        | requirements::TEMPO
        | requirements::TIME_SIGNATURE
        | requirements::TRANSPORT_STATE
}
