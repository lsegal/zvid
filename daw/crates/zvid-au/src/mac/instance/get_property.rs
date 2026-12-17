//! `AudioUnitGetProperty`: writing each property's value for the host.

use std::ffi::c_void;
use std::ptr::{self};
use std::sync::atomic::Ordering;

use objc2::rc::Retained;
use objc2_audio_toolbox::{
    AUChannelInfo, AUPreset, AudioUnitElement, AudioUnitPropertyID, AudioUnitScope,
    HostCallbackInfo, kAudioUnitErr_InvalidProperty, kAudioUnitProperty_BypassEffect,
    kAudioUnitProperty_ClassInfo, kAudioUnitProperty_CocoaUI, kAudioUnitProperty_ElementCount,
    kAudioUnitProperty_HostCallbacks, kAudioUnitProperty_LastRenderError,
    kAudioUnitProperty_Latency, kAudioUnitProperty_MaximumFramesPerSlice,
    kAudioUnitProperty_ParameterList, kAudioUnitProperty_PresentPreset,
    kAudioUnitProperty_SampleRate, kAudioUnitProperty_StreamFormat,
    kAudioUnitProperty_SupportedNumChannels, kAudioUnitProperty_TailTime, kAudioUnitScope_Input,
};
use objc2_core_audio_types::kAudio_ParamError;

use crate::mac::{class_info, view};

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
