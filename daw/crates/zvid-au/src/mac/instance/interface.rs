//! The plug-in interface entry points the host calls through `Lookup`.

use std::cell::UnsafeCell;
use std::ffi::{c_uint, c_void};
use std::mem::{self, size_of};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::ptr::{self, NonNull};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicPtr, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_audio_toolbox::{
    AUChannelInfo, AUPreset, AURenderCallback, AURenderCallbackStruct, AudioComponentInstance,
    AudioComponentMethod, AudioComponentPlugInInterface, AudioUnit, AudioUnitCocoaViewInfo,
    AudioUnitConnection, AudioUnitElement, AudioUnitGetProperty, AudioUnitPropertyID,
    AudioUnitPropertyListenerProc, AudioUnitRender, AudioUnitRenderActionFlags, AudioUnitScope,
    HostCallbackInfo, OpaqueAudioComponentInstance, kAudioUnitAddPropertyListenerSelect,
    kAudioUnitAddRenderNotifySelect, kAudioUnitErr_CannotDoInCurrentContext,
    kAudioUnitErr_FormatNotSupported, kAudioUnitErr_Initialized, kAudioUnitErr_InvalidElement,
    kAudioUnitErr_InvalidParameter, kAudioUnitErr_InvalidProperty,
    kAudioUnitErr_InvalidPropertyValue, kAudioUnitErr_InvalidScope, kAudioUnitErr_NoConnection,
    kAudioUnitErr_PropertyNotWritable, kAudioUnitErr_TooManyFramesToProcess,
    kAudioUnitErr_Uninitialized, kAudioUnitGetParameterSelect, kAudioUnitGetPropertyInfoSelect,
    kAudioUnitGetPropertySelect, kAudioUnitInitializeSelect, kAudioUnitProperty_BypassEffect,
    kAudioUnitProperty_ClassInfo, kAudioUnitProperty_CocoaUI, kAudioUnitProperty_ElementCount,
    kAudioUnitProperty_HostCallbacks, kAudioUnitProperty_LastRenderError,
    kAudioUnitProperty_Latency, kAudioUnitProperty_MakeConnection,
    kAudioUnitProperty_MaximumFramesPerSlice, kAudioUnitProperty_ParameterList,
    kAudioUnitProperty_PresentPreset, kAudioUnitProperty_SampleRate,
    kAudioUnitProperty_SetRenderCallback, kAudioUnitProperty_StreamFormat,
    kAudioUnitProperty_SupportedNumChannels, kAudioUnitProperty_TailTime,
    kAudioUnitRemovePropertyListenerSelect, kAudioUnitRemovePropertyListenerWithUserDataSelect,
    kAudioUnitRemoveRenderNotifySelect, kAudioUnitRenderSelect, kAudioUnitResetSelect,
    kAudioUnitScheduleParametersSelect, kAudioUnitScope_Global, kAudioUnitScope_Input,
    kAudioUnitScope_Output, kAudioUnitSetParameterSelect, kAudioUnitSetPropertySelect,
    kAudioUnitUninitializeSelect,
};
use objc2_core_audio_types::{
    AudioBuffer, AudioBufferList, AudioStreamBasicDescription, AudioTimeStamp, AudioTimeStampFlags,
    kAudio_ParamError, kAudioFormatFlagIsNonInterleaved, kAudioFormatFlagsNativeFloatPacked,
    kAudioFormatLinearPCM,
};
use objc2_foundation::NSString;
use zvid_daw_core::swap::Swap;
use zvid_daw_core::{
    AudioTap, Command, ProcessSnapshot, Producer, RecordRoot, SharedLiveStatus, State, TakeChange,
    TakeFeed, TapWriter, audio_tap, ring,
};
use zvid_daw_ui::{Backend, HostLink, instance_backend};

use crate::mac::control::{Control, Inputs};
use crate::mac::log::log;
use crate::mac::{class_info, view};
use crate::transport::{HostReading, host_ticks_to_sec, snapshot};

use super::{AudioUnitInstance, Listener, ListenerProc, PANIC_STATUS, RenderNotify, RenderProc, lock};

type Method = unsafe extern "C-unwind" fn(NonNull<c_void>, ...) -> i32;

/// Runs a handler on the instance, turning a panic into an error status.
///
/// # Safety
///
/// `this` must be the pointer the factory returned.
unsafe fn with(this: NonNull<c_void>, handler: impl FnOnce(&AudioUnitInstance) -> i32) -> i32 {
    // SAFETY: the host passes back the pointer the factory returned.
    let instance = unsafe { this.cast::<AudioUnitInstance>().as_ref() };
    catch_unwind(AssertUnwindSafe(|| handler(instance))).unwrap_or(PANIC_STATUS)
}

pub(super) unsafe extern "C-unwind" fn open(this: NonNull<c_void>, unit: AudioComponentInstance) -> i32 {
    unsafe {
        with(this, |instance| {
            instance.unit.store(unit, Ordering::Release);
            0
        })
    }
}

pub(super) unsafe extern "C-unwind" fn close(this: NonNull<c_void>) -> i32 {
    // SAFETY: the factory created this box; the host closes it exactly once.
    drop(unsafe { Box::from_raw(this.cast::<AudioUnitInstance>().as_ptr()) });
    0
}

pub(super) unsafe extern "C-unwind" fn lookup(selector: i16) -> AudioComponentMethod {
    let method: *const () = match selector as c_uint {
        kAudioUnitInitializeSelect => initialize as *const (),
        kAudioUnitUninitializeSelect => uninitialize as *const (),
        kAudioUnitGetPropertyInfoSelect => get_property_info as *const (),
        kAudioUnitGetPropertySelect => get_property as *const (),
        kAudioUnitSetPropertySelect => set_property as *const (),
        kAudioUnitAddPropertyListenerSelect => add_property_listener as *const (),
        kAudioUnitRemovePropertyListenerSelect => remove_property_listener as *const (),
        kAudioUnitRemovePropertyListenerWithUserDataSelect => {
            remove_property_listener_with_user_data as *const ()
        }
        kAudioUnitAddRenderNotifySelect => add_render_notify as *const (),
        kAudioUnitRemoveRenderNotifySelect => remove_render_notify as *const (),
        kAudioUnitGetParameterSelect => get_parameter as *const (),
        kAudioUnitSetParameterSelect => set_parameter as *const (),
        kAudioUnitScheduleParametersSelect => schedule_parameters as *const (),
        kAudioUnitRenderSelect => render as *const (),
        kAudioUnitResetSelect => reset as *const (),
        _ => return None,
    };
    // SAFETY: AudioToolbox calls each selector's method with that selector's
    // concrete prototype, which is what each function above implements; the
    // variadic type is only how the table stores them.
    Some(unsafe { mem::transmute::<*const (), Method>(method) })
}

unsafe extern "C-unwind" fn initialize(this: NonNull<c_void>) -> i32 {
    unsafe { with(this, AudioUnitInstance::initialize) }
}

unsafe extern "C-unwind" fn uninitialize(this: NonNull<c_void>) -> i32 {
    unsafe { with(this, AudioUnitInstance::uninitialize) }
}

unsafe extern "C-unwind" fn get_property_info(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    scope: AudioUnitScope,
    element: AudioUnitElement,
    out_size: *mut u32,
    out_writable: *mut u8,
) -> i32 {
    unsafe {
        with(this, |instance| {
            match instance.property_info(id, scope, element) {
                Ok((size, writable)) => {
                    if !out_size.is_null() {
                        *out_size = size as u32;
                    }
                    if !out_writable.is_null() {
                        *out_writable = u8::from(writable);
                    }
                    0
                }
                Err(status) => status,
            }
        })
    }
}

unsafe extern "C-unwind" fn get_property(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    scope: AudioUnitScope,
    element: AudioUnitElement,
    out_data: *mut c_void,
    io_size: *mut u32,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let Some(size) = io_size.as_mut() else {
                return kAudio_ParamError;
            };
            if out_data.is_null() {
                return kAudio_ParamError;
            }
            instance.get_property(id, scope, element, out_data, size)
        })
    }
}

unsafe extern "C-unwind" fn set_property(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    scope: AudioUnitScope,
    element: AudioUnitElement,
    data: *const c_void,
    size: u32,
) -> i32 {
    unsafe {
        with(this, |instance| {
            instance.set_property(id, scope, element, data, size)
        })
    }
}

unsafe extern "C-unwind" fn add_property_listener(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    proc_: AudioUnitPropertyListenerProc,
    user_data: *mut c_void,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let Some(proc_) = proc_ else {
                return kAudio_ParamError;
            };
            lock(&instance.listeners).push(Listener {
                property: id,
                proc_: listener_proc(proc_),
                user_data,
            });
            0
        })
    }
}

unsafe extern "C-unwind" fn remove_property_listener(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    proc_: AudioUnitPropertyListenerProc,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let proc_ = proc_.map(listener_proc);
            lock(&instance.listeners).retain(|listener| {
                !(listener.property == id && same_fn(Some(listener.proc_), proc_))
            });
            0
        })
    }
}

unsafe extern "C-unwind" fn remove_property_listener_with_user_data(
    this: NonNull<c_void>,
    id: AudioUnitPropertyID,
    proc_: AudioUnitPropertyListenerProc,
    user_data: *mut c_void,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let proc_ = proc_.map(listener_proc);
            lock(&instance.listeners).retain(|listener| {
                !(listener.property == id
                    && same_fn(Some(listener.proc_), proc_)
                    && listener.user_data == user_data)
            });
            0
        })
    }
}

unsafe extern "C-unwind" fn add_render_notify(
    this: NonNull<c_void>,
    proc_: AURenderCallback,
    user_data: *mut c_void,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let Some(proc_) = proc_ else {
                return kAudio_ParamError;
            };
            let notify = RenderNotify {
                proc_: render_proc(proc_),
                user_data,
            };
            instance
                .render_notifies
                .update(|notifies| [notifies.as_slice(), &[notify]].concat());
            0
        })
    }
}

unsafe extern "C-unwind" fn remove_render_notify(
    this: NonNull<c_void>,
    proc_: AURenderCallback,
    user_data: *mut c_void,
) -> i32 {
    unsafe {
        with(this, |instance| {
            let proc_ = proc_.map(render_proc);
            instance.render_notifies.update(|notifies| {
                notifies
                    .iter()
                    .filter(|notify| {
                        !(same_fn(Some(notify.proc_), proc_) && notify.user_data == user_data)
                    })
                    .copied()
                    .collect()
            });
            0
        })
    }
}

unsafe extern "C-unwind" fn get_parameter(
    _this: NonNull<c_void>,
    _id: u32,
    _scope: AudioUnitScope,
    _element: AudioUnitElement,
    _value: *mut f32,
) -> i32 {
    kAudioUnitErr_InvalidParameter
}

unsafe extern "C-unwind" fn set_parameter(
    _this: NonNull<c_void>,
    _id: u32,
    _scope: AudioUnitScope,
    _element: AudioUnitElement,
    _value: f32,
    _buffer_offset: u32,
) -> i32 {
    kAudioUnitErr_InvalidParameter
}

unsafe extern "C-unwind" fn schedule_parameters(
    _this: NonNull<c_void>,
    _events: *const c_void,
    count: u32,
) -> i32 {
    if count == 0 {
        0
    } else {
        kAudioUnitErr_InvalidParameter
    }
}

unsafe extern "C-unwind" fn render(
    this: NonNull<c_void>,
    flags: *mut AudioUnitRenderActionFlags,
    time_stamp: *const AudioTimeStamp,
    bus: u32,
    frames: u32,
    io_data: *mut AudioBufferList,
) -> i32 {
    unsafe {
        with(this, |instance| {
            instance.render(flags, time_stamp, bus, frames, io_data)
        })
    }
}

unsafe extern "C-unwind" fn reset(
    _this: NonNull<c_void>,
    _scope: AudioUnitScope,
    _element: AudioUnitElement,
) -> i32 {
    0
}

/// Whether two optional function pointers are the same function.
fn same_fn<F: Copy>(a: Option<F>, b: Option<F>) -> bool {
    match (a, b) {
        // SAFETY: function pointers are pointer-sized.
        (Some(a), Some(b)) => unsafe {
            mem::transmute_copy::<F, usize>(&a) == mem::transmute_copy::<F, usize>(&b)
        },
        (None, None) => true,
        _ => false,
    }
}

/// The binding's listener type with the user-data pointer made nullable.
fn listener_proc(
    proc_: unsafe extern "C-unwind" fn(
        NonNull<c_void>,
        AudioUnit,
        AudioUnitPropertyID,
        AudioUnitScope,
        AudioUnitElement,
    ),
) -> ListenerProc {
    // SAFETY: `NonNull<T>` and `*mut T` share an ABI; hosts may register a
    // null user-data pointer, which the binding's type cannot express.
    unsafe { mem::transmute(proc_) }
}

/// The binding's render callback type with its pointers made nullable.
pub(super) fn render_proc(
    proc_: unsafe extern "C-unwind" fn(
        NonNull<c_void>,
        NonNull<AudioUnitRenderActionFlags>,
        NonNull<AudioTimeStamp>,
        u32,
        u32,
        *mut AudioBufferList,
    ) -> i32,
) -> RenderProc {
    // SAFETY: `NonNull<T>` and `*mut T`/`*const T` share an ABI; hosts may
    // register a null user-data pointer.
    unsafe { mem::transmute(proc_) }
}
