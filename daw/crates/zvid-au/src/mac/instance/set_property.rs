//! `AudioUnitSetProperty`: reading each property's value from the host,
//! including stream formats and ClassInfo restores.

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

use super::interface::render_proc;
use super::{AudioUnitInstance, DEFAULT_PRESET_NAME, Format, Input, Preset, lock};

impl AudioUnitInstance {
    /// # Safety
    ///
    /// `data` must be valid for reads of `size` bytes.
    pub(super) unsafe fn set_property(
        &self,
        id: AudioUnitPropertyID,
        scope: AudioUnitScope,
        element: AudioUnitElement,
        data: *const c_void,
        size: u32,
    ) -> i32 {
        let (needed, writable) = match self.property_info(id, scope, element) {
            Ok(info) => info,
            Err(status) => return status,
        };
        if !writable {
            return kAudioUnitErr_PropertyNotWritable;
        }
        if data.is_null() {
            return kAudio_ParamError;
        }
        // Old hosts may pass a shorter HostCallbackInfo; everything else must
        // be complete.
        if id != kAudioUnitProperty_HostCallbacks && (size as usize) < needed {
            return kAudio_ParamError;
        }
        // SAFETY: `data` holds at least `needed` bytes (or, for
        // HostCallbacks, `size` bytes), the size of each value read below.
        let status = unsafe {
            match id {
                kAudioUnitProperty_ClassInfo => self.restore(read::<*const AnyObject>(data)),
                kAudioUnitProperty_MakeConnection => {
                    let connection = read::<AudioUnitConnection>(data);
                    self.input.store(if connection.sourceAudioUnit.is_null() {
                        Input::None
                    } else {
                        Input::Connection(connection)
                    });
                    0
                }
                kAudioUnitProperty_SetRenderCallback => {
                    let callback = read::<AURenderCallbackStruct>(data);
                    self.input.store(match callback.inputProc {
                        None => Input::None,
                        Some(proc_) => Input::Callback {
                            proc_: render_proc(proc_),
                            user_data: callback.inputProcRefCon,
                        },
                    });
                    0
                }
                kAudioUnitProperty_SampleRate => {
                    let sample_rate = read::<f64>(data);
                    if !(sample_rate.is_finite() && sample_rate > 0.0) {
                        return kAudioUnitErr_InvalidPropertyValue;
                    }
                    self.set_format(scope, |format| Format {
                        sample_rate,
                        ..format
                    })
                }
                kAudioUnitProperty_StreamFormat => {
                    let Some(new) = Format::from_description(&read(data)) else {
                        return kAudioUnitErr_FormatNotSupported;
                    };
                    self.set_format(scope, |_| new)
                }
                kAudioUnitProperty_MaximumFramesPerSlice => {
                    let frames = read::<u32>(data);
                    let mut config = lock(&self.config);
                    if frames == 0 {
                        kAudioUnitErr_InvalidPropertyValue
                    } else if frames == config.max_frames {
                        0
                    } else if self.is_initialized() {
                        kAudioUnitErr_Initialized
                    } else {
                        config.max_frames = frames;
                        0
                    }
                }
                kAudioUnitProperty_BypassEffect => {
                    self.bypass.store(read::<u32>(data) != 0, Ordering::Release);
                    0
                }
                kAudioUnitProperty_HostCallbacks => {
                    let mut info = HostCallbackInfo {
                        hostUserData: ptr::null_mut(),
                        beatAndTempoProc: None,
                        musicalTimeLocationProc: None,
                        transportStateProc: None,
                        transportStateProc2: None,
                    };
                    let bytes = (size as usize).min(size_of::<HostCallbackInfo>());
                    ptr::copy_nonoverlapping(
                        data.cast::<u8>(),
                        ptr::from_mut(&mut info).cast::<u8>(),
                        bytes,
                    );
                    self.host_callbacks.store(Some(info));
                    0
                }
                kAudioUnitProperty_PresentPreset => {
                    let preset = read::<AUPreset>(data);
                    // There are no factory presets, so only user presets
                    // (negative numbers, with a name) are accepted.
                    let name = preset.presetName.cast::<NSString>().cast_mut();
                    match Retained::retain(name) {
                        Some(name) if preset.presetNumber < 0 => {
                            *lock(&self.preset) = Preset {
                                number: preset.presetNumber,
                                name,
                            };
                            0
                        }
                        _ => kAudioUnitErr_InvalidPropertyValue,
                    }
                }
                _ => kAudioUnitErr_InvalidProperty,
            }
        };
        if status == 0 {
            self.notify(id, scope, element);
            if id == kAudioUnitProperty_SampleRate {
                self.notify(kAudioUnitProperty_StreamFormat, scope, element);
            }
        }
        status
    }

    fn set_format(&self, scope: AudioUnitScope, change: impl FnOnce(Format) -> Format) -> i32 {
        let mut config = lock(&self.config);
        let initialized = self.is_initialized();
        let format = if scope == kAudioUnitScope_Input {
            &mut config.input_format
        } else {
            &mut config.output_format
        };
        let new = change(*format);
        if new == *format {
            0
        } else if initialized {
            kAudioUnitErr_Initialized
        } else {
            *format = new;
            0
        }
    }

    fn restore(&self, object: *const AnyObject) -> i32 {
        // SAFETY: the host passes a CFPropertyListRef, a valid object.
        let Some(object) = (unsafe { object.as_ref() }) else {
            return kAudio_ParamError;
        };
        match class_info::restore(object) {
            Ok(restored) => {
                if let Some(state) = restored.state {
                    *self.state() = state;
                    log(&format!("restored state: {}", self.state().summary()));
                }
                *lock(&self.preset) = Preset {
                    number: -1,
                    name: restored
                        .preset_name
                        .unwrap_or_else(|| NSString::from_str(DEFAULT_PRESET_NAME)),
                };
                self.notify(kAudioUnitProperty_PresentPreset, kAudioUnitScope_Global, 0);
                0
            }
            Err(status) => {
                log(&format!("ignoring unreadable ClassInfo ({status})"));
                status
            }
        }
    }
}

/// # Safety
///
/// `data` must be valid for an unaligned read of a `T`.
unsafe fn read<T>(data: *const c_void) -> T {
    unsafe { data.cast::<T>().read_unaligned() }
}
