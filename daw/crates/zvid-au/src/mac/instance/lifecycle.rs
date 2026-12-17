//! Initialize and Uninitialize: setting up the render scratch and
//! starting and stopping the control thread.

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

use super::{AudioUnitInstance, lock};

impl AudioUnitInstance {
    pub(super) fn initialize(&self) -> i32 {
        let config = lock(&self.config);
        if self.is_initialized() {
            return 0;
        }
        if config.input_format != config.output_format {
            return kAudioUnitErr_FormatNotSupported;
        }
        // SAFETY: the unit is uninitialized, so render is not running, and
        // the config lock keeps other `initialize` calls out.
        let scratch = unsafe { &mut *self.scratch.get() };
        let channels = config.output_format.channels as usize;
        scratch.channels = channels;
        scratch.max_frames = config.max_frames;
        scratch.sample_rate = config.output_format.sample_rate;
        scratch.samples = vec![0.0; channels * config.max_frames as usize];
        let list_bytes = size_of::<AudioBufferList>() + (channels - 1) * size_of::<AudioBuffer>();
        scratch.list = vec![0; list_bytes.div_ceil(size_of::<u64>())];
        self.initialized.store(true, Ordering::Release);
        if let Some(inputs) = lock(&self.inputs).take() {
            let instance = ptr::from_ref(self) as usize;
            *lock(&self.control) = Control::start(
                inputs,
                Arc::clone(&self.state),
                self.takes.clone(),
                self.live.clone(),
                move || {
                    // SAFETY: the instance stops and joins the control thread
                    // before it is freed, so it outlives this call.
                    let instance = unsafe { &*(instance as *const Self) };
                    // Hosts save ClassInfo, so this tells them the set changed.
                    instance.notify(kAudioUnitProperty_ClassInfo, kAudioUnitScope_Global, 0);
                },
                // SAFETY: as above.
                move || unsafe { &*(instance as *const Self) }.backend(),
            );
        }
        0
    }

    pub(super) fn uninitialize(&self) -> i32 {
        let _config = lock(&self.config);
        self.initialized.store(false, Ordering::Release);
        self.stop_control();
        0
    }

    /// Stops the control thread, taking back its inputs.
    pub(super) fn stop_control(&self) {
        if let Some(control) = lock(&self.control).take() {
            *lock(&self.inputs) = control.stop();
        }
    }
}
