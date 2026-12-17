//! Property sizes and writability, and the scope and element checks
//! behind them.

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

use super::{AudioUnitInstance, INSTANCE_PROPERTY};

impl AudioUnitInstance {
    /// The size and writability of a property, or why it is unavailable.
    pub(super) fn property_info(
        &self,
        id: AudioUnitPropertyID,
        scope: AudioUnitScope,
        element: AudioUnitElement,
    ) -> Result<(usize, bool), i32> {
        match id {
            kAudioUnitProperty_ClassInfo => {
                global(scope, element, size_of::<*const c_void>(), true)
            }
            kAudioUnitProperty_MakeConnection => {
                input(scope, element, size_of::<AudioUnitConnection>(), true)
            }
            kAudioUnitProperty_SetRenderCallback => {
                input(scope, element, size_of::<AURenderCallbackStruct>(), true)
            }
            kAudioUnitProperty_SampleRate => bus(scope, element, size_of::<f64>(), true),
            kAudioUnitProperty_StreamFormat => bus(
                scope,
                element,
                size_of::<AudioStreamBasicDescription>(),
                true,
            ),
            kAudioUnitProperty_ElementCount => {
                valid_scope(scope)?;
                Ok((size_of::<u32>(), false))
            }
            kAudioUnitProperty_ParameterList => {
                valid_scope(scope)?;
                Ok((0, false))
            }
            kAudioUnitProperty_Latency | kAudioUnitProperty_TailTime => {
                global(scope, element, size_of::<f64>(), false)
            }
            kAudioUnitProperty_SupportedNumChannels => {
                global(scope, element, size_of::<AUChannelInfo>(), false)
            }
            kAudioUnitProperty_MaximumFramesPerSlice => {
                global(scope, element, size_of::<u32>(), true)
            }
            kAudioUnitProperty_LastRenderError => global(scope, element, size_of::<i32>(), false),
            kAudioUnitProperty_BypassEffect => global(scope, element, size_of::<u32>(), true),
            kAudioUnitProperty_HostCallbacks => {
                global(scope, element, size_of::<HostCallbackInfo>(), true)
            }
            kAudioUnitProperty_CocoaUI => {
                global(scope, element, size_of::<AudioUnitCocoaViewInfo>(), false)
            }
            kAudioUnitProperty_PresentPreset => global(scope, element, size_of::<AUPreset>(), true),
            INSTANCE_PROPERTY => global(scope, element, size_of::<*const Self>(), false),
            _ => Err(kAudioUnitErr_InvalidProperty),
        }
    }
}

fn valid_scope(scope: AudioUnitScope) -> Result<(), i32> {
    match scope {
        kAudioUnitScope_Global | kAudioUnitScope_Input | kAudioUnitScope_Output => Ok(()),
        _ => Err(kAudioUnitErr_InvalidScope),
    }
}

fn global(
    scope: AudioUnitScope,
    element: AudioUnitElement,
    size: usize,
    writable: bool,
) -> Result<(usize, bool), i32> {
    if scope != kAudioUnitScope_Global {
        return Err(kAudioUnitErr_InvalidScope);
    }
    if element != 0 {
        return Err(kAudioUnitErr_InvalidElement);
    }
    Ok((size, writable))
}

fn input(
    scope: AudioUnitScope,
    element: AudioUnitElement,
    size: usize,
    writable: bool,
) -> Result<(usize, bool), i32> {
    if scope != kAudioUnitScope_Input {
        return Err(kAudioUnitErr_InvalidScope);
    }
    if element != 0 {
        return Err(kAudioUnitErr_InvalidElement);
    }
    Ok((size, writable))
}

fn bus(
    scope: AudioUnitScope,
    element: AudioUnitElement,
    size: usize,
    writable: bool,
) -> Result<(usize, bool), i32> {
    if scope != kAudioUnitScope_Input && scope != kAudioUnitScope_Output {
        return Err(kAudioUnitErr_InvalidScope);
    }
    if element != 0 {
        return Err(kAudioUnitErr_InvalidElement);
    }
    Ok((size, writable))
}
