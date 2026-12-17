//! The audio buses and `process()`: the pass-through copy, transport
//! snapshots and the input-audio tap.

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

impl Component {
    pub(super) fn bus_count(media: i32) -> i32 {
        i32::from(media == MEDIA_AUDIO)
    }

    pub(super) unsafe fn bus_info(media: i32, dir: i32, index: i32, bus: *mut BusInfo) -> TResult {
        if bus.is_null() || media != MEDIA_AUDIO || index != 0 {
            return INVALID_ARGUMENT;
        }
        let name = match dir {
            DIRECTION_INPUT => "Input",
            DIRECTION_OUTPUT => "Output",
            _ => return INVALID_ARGUMENT,
        };
        let bus = unsafe { &mut *bus };
        bus.media_type = MEDIA_AUDIO;
        bus.direction = dir;
        bus.channel_count = 2;
        copy_utf16(&mut bus.name, name);
        bus.bus_type = BUS_MAIN;
        bus.flags = BUS_DEFAULT_ACTIVE;
        OK
    }

    /// # Safety
    /// Called only from the host's audio thread, with `data` valid for the
    /// call.
    pub(super) unsafe fn process(&self, data: *mut ProcessData) -> TResult {
        let Some(data) = (unsafe { data.as_mut() }) else {
            return INVALID_ARGUMENT;
        };
        // SAFETY: `process()` is never called concurrently.
        let audio = unsafe { &mut *self.audio.get() };
        audio.block += 1;
        let now = clock::now_sec();
        let context = unsafe { data.process_context.as_ref() };
        if let Some(context) = context {
            audio
                .transport
                .push(snapshot(context, audio.block, data.num_samples, now));
        }
        if data.symbolic_sample_size != SAMPLE_32 {
            return NOT_IMPLEMENTED;
        }
        let frames = usize::try_from(data.num_samples).unwrap_or(0);
        let input = if data.num_inputs > 0 {
            unsafe { data.inputs.as_ref() }
        } else {
            None
        };
        let output = if data.num_outputs > 0 {
            unsafe { data.outputs.as_mut() }
        } else {
            None
        };
        unsafe {
            // Tap before copying: with in-place buffers, the input is the
            // output.
            if self.tap_enabled.load(Ordering::Acquire)
                && let Some(left) = input.and_then(|bus| channel(bus, 0))
            {
                let right = input.and_then(|bus| channel(bus, 1)).unwrap_or(left);
                let sample_rate = context
                    .map(|context| context.sample_rate)
                    .filter(|rate| *rate > 0.0)
                    .unwrap_or_else(|| f64::from_bits(self.sample_rate.load(Ordering::Relaxed)));
                // A full tap drops the whole block and counts it.
                if sample_rate > 0.0 {
                    audio.tap.push(now, sample_rate, frames, |frame| {
                        [*left.add(frame), *right.add(frame)]
                    });
                }
            }
            if let Some(output) = output {
                pass_through(input, output, frames);
            }
        }
        OK
    }
}

/// Sample pointer of channel `index`, if the bus has it.
unsafe fn channel(bus: &AudioBusBuffers, index: usize) -> Option<*mut f32> {
    let count = usize::try_from(bus.num_channels).unwrap_or(0);
    if index >= count || bus.channel_buffers.is_null() {
        return None;
    }
    let samples = unsafe { *bus.channel_buffers.add(index) }.cast::<f32>();
    (!samples.is_null()).then_some(samples)
}

/// Copies input channels to the matching output channels and silences
/// output channels without an input.
unsafe fn pass_through(
    input: Option<&AudioBusBuffers>,
    output: &mut AudioBusBuffers,
    frames: usize,
) {
    let channels = usize::try_from(output.num_channels).unwrap_or(0);
    let mut silent = 0u64;
    for index in 0..channels {
        let Some(target) = (unsafe { channel(output, index) }) else {
            continue;
        };
        match input.and_then(|bus| unsafe { channel(bus, index) }) {
            Some(source) => {
                if source != target {
                    unsafe { ptr::copy(source, target, frames) };
                }
                if index < 64 {
                    let from_input = input.map_or(0, |bus| bus.silence_flags);
                    silent |= from_input & (1 << index);
                }
            }
            None => {
                unsafe { ptr::write_bytes(target, 0, frames) };
                if index < 64 {
                    silent |= 1 << index;
                }
            }
        }
    }
    output.silence_flags = silent;
}
