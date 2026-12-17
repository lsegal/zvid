//! Initialize and Uninitialize: setting up the render scratch and
//! starting and stopping the control thread.

use std::mem::size_of;
use std::ptr::{self};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use objc2_audio_toolbox::{
    kAudioUnitErr_FormatNotSupported, kAudioUnitProperty_ClassInfo, kAudioUnitScope_Global,
};
use objc2_core_audio_types::{AudioBuffer, AudioBufferList};

use crate::mac::control::Control;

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
