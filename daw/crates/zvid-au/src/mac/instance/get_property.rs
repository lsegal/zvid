//! `AudioUnitGetProperty`: writing each property's value for the host.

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

use super::{AudioUnitInstance, INSTANCE_PROPERTY, lock};

impl AudioUnitInstance {
    /// # Safety
    ///
    /// `data` must be valid for writes of `size` bytes.
    pub(super) unsafe fn get_property(
        &self,
        id: AudioUnitPropertyID,
        scope: AudioUnitScope,
        element: AudioUnitElement,
        data: *mut c_void,
        size: &mut u32,
    ) -> i32 {
        let (needed, _) = match self.property_info(id, scope, element) {
            Ok(info) => info,
            Err(status) => return status,
        };
        if (*size as usize) < needed {
            return kAudio_ParamError;
        }
        let config = self.config();
        let bus_format = || {
            if scope == kAudioUnitScope_Input {
                config.input_format
            } else {
                config.output_format
            }
        };
        // SAFETY: `data` holds at least `needed` bytes, the size of each
        // value written below.
        unsafe {
            match id {
                kAudioUnitProperty_ClassInfo => {
                    let dictionary =
                        class_info::save(&self.state(), &lock(&self.preset).name.clone());
                    // The host owns, and releases, the returned property list.
                    write(
                        data,
                        Retained::into_raw(dictionary).cast::<c_void>().cast_const(),
                    );
                }
                kAudioUnitProperty_SampleRate => write(data, bus_format().sample_rate),
                kAudioUnitProperty_StreamFormat => write(data, bus_format().description()),
                kAudioUnitProperty_ElementCount => write(data, 1u32),
                kAudioUnitProperty_ParameterList => {}
                kAudioUnitProperty_Latency | kAudioUnitProperty_TailTime => write(data, 0f64),
                kAudioUnitProperty_SupportedNumChannels => write(
                    data,
                    // -1/-1: any channel count, as long as input matches output.
                    AUChannelInfo {
                        inChannels: -1,
                        outChannels: -1,
                    },
                ),
                kAudioUnitProperty_MaximumFramesPerSlice => write(data, config.max_frames),
                kAudioUnitProperty_LastRenderError => {
                    // Reading the error clears it.
                    write(data, self.last_render_error.swap(0, Ordering::AcqRel));
                }
                kAudioUnitProperty_BypassEffect => {
                    write(data, u32::from(self.bypass.load(Ordering::Acquire)));
                }
                kAudioUnitProperty_HostCallbacks => write(
                    data,
                    self.host_callbacks.load().unwrap_or(HostCallbackInfo {
                        hostUserData: ptr::null_mut(),
                        beatAndTempoProc: None,
                        musicalTimeLocationProc: None,
                        transportStateProc: None,
                        transportStateProc2: None,
                    }),
                ),
                kAudioUnitProperty_CocoaUI => match view::cocoa_view_info() {
                    Some(info) => write(data, info),
                    None => return kAudioUnitErr_InvalidProperty,
                },
                kAudioUnitProperty_PresentPreset => {
                    let preset = lock(&self.preset);
                    // The host owns, and releases, the returned name.
                    let name = Retained::into_raw(preset.name.clone());
                    write(
                        data,
                        AUPreset {
                            presetNumber: preset.number,
                            presetName: name.cast_const().cast(),
                        },
                    );
                }
                INSTANCE_PROPERTY => write(data, ptr::from_ref(self)),
                _ => return kAudioUnitErr_InvalidProperty,
            }
        }
        *size = needed as u32;
        0
    }
}

/// # Safety
///
/// `data` must be valid for an unaligned write of a `T`.
unsafe fn write<T>(data: *mut c_void, value: T) {
    unsafe { data.cast::<T>().write_unaligned(value) };
}
