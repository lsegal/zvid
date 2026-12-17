//! `AudioUnitRender`: pulling input, passing it through, and feeding the
//! transport ring and the audio tap.

use std::mem::size_of;
use std::ptr::{self, NonNull};
use std::sync::atomic::Ordering;

use objc2_audio_toolbox::{
    AudioUnitRender, AudioUnitRenderActionFlags, kAudioUnitErr_InvalidElement,
    kAudioUnitErr_NoConnection, kAudioUnitErr_TooManyFramesToProcess, kAudioUnitErr_Uninitialized,
};
use objc2_core_audio_types::{
    AudioBuffer, AudioBufferList, AudioTimeStamp, AudioTimeStampFlags, kAudio_ParamError,
};

use crate::transport::{host_ticks_to_sec, snapshot};

use super::host::{host_now, read_host};
use super::{AudioUnitInstance, Input, Scratch};

impl AudioUnitInstance {
    /// # Safety
    ///
    /// All pointers come straight from the host's `AudioUnitRender` call.
    pub(super) unsafe fn render(
        &self,
        flags: *mut AudioUnitRenderActionFlags,
        time_stamp: *const AudioTimeStamp,
        bus: u32,
        frames: u32,
        io_data: *mut AudioBufferList,
    ) -> i32 {
        if !self.is_initialized() {
            return kAudioUnitErr_Uninitialized;
        }
        // SAFETY: hosts never render a unit concurrently with itself or with
        // `Initialize`, the only writer.
        let scratch = unsafe { &mut *self.scratch.get() };
        scratch.block += 1;
        if bus != 0 {
            return kAudioUnitErr_InvalidElement;
        }
        if frames > scratch.max_frames {
            return kAudioUnitErr_TooManyFramesToProcess;
        }
        let (Some(time_stamp), Some(io_data)) =
            (NonNull::new(time_stamp.cast_mut()), NonNull::new(io_data))
        else {
            return kAudio_ParamError;
        };
        let channels = scratch.channels;
        // SAFETY: the host passes a valid buffer list and time stamp.
        let time_stamp = unsafe { time_stamp.as_ref() };
        if unsafe { io_data.as_ref() }.mNumberBuffers as usize != channels {
            return kAudio_ParamError;
        }
        let mut action_flags = if flags.is_null() {
            AudioUnitRenderActionFlags(0)
        } else {
            // SAFETY: non-null host pointer.
            unsafe { *flags }
        };

        self.call_render_notifies(
            action_flags | AudioUnitRenderActionFlags::UnitRenderAction_PreRender,
            time_stamp,
            bus,
            frames,
            io_data,
        );

        // SAFETY: the host passes a valid buffer list, and nothing else
        // touches it until the post-render notification.
        let io_buffers = unsafe { buffers_mut(io_data) };
        // SAFETY: `frames <= max_frames`, checked above.
        let input = unsafe { scratch_list(scratch, frames) };
        let mut input_flags = AudioUnitRenderActionFlags(0);
        let status = match *self.input.load() {
            Input::None => kAudioUnitErr_NoConnection,
            // SAFETY: the host registered this callback to provide input.
            Input::Callback { proc_, user_data } => unsafe {
                proc_(
                    user_data,
                    &mut input_flags,
                    time_stamp,
                    0,
                    frames,
                    input.as_ptr(),
                )
            },
            // SAFETY: the host connected this unit's input to that unit.
            Input::Connection(connection) => unsafe {
                AudioUnitRender(
                    connection.sourceAudioUnit,
                    &mut input_flags,
                    NonNull::from(time_stamp),
                    connection.sourceOutputNumber,
                    frames,
                    input,
                )
            },
        };
        if status != 0 {
            self.last_render_error.store(status, Ordering::Release);
            return status;
        }

        // SAFETY: the input provider filled `input`, which may now point at
        // its own buffers.
        let input_buffers = unsafe { buffers_mut(input) };
        if input_buffers.len() != channels {
            return kAudio_ParamError;
        }
        let bytes = frames * size_of::<f32>() as u32;
        for (output, input) in io_buffers.iter_mut().zip(input_buffers.iter()) {
            if input.mData.is_null() {
                return kAudio_ParamError;
            }
            if output.mData.is_null() {
                // The host asked us to provide the buffer.
                output.mData = input.mData;
            } else if output.mData != input.mData {
                // SAFETY: both buffers hold at least `frames` samples.
                unsafe {
                    ptr::copy(
                        input.mData.cast::<f32>(),
                        output.mData.cast::<f32>(),
                        frames as usize,
                    );
                }
            }
            output.mNumberChannels = 1;
            output.mDataByteSize = bytes;
        }
        action_flags.remove(AudioUnitRenderActionFlags::UnitRenderAction_OutputIsSilence);
        action_flags |= input_flags & AudioUnitRenderActionFlags::UnitRenderAction_OutputIsSilence;
        if !flags.is_null() {
            // SAFETY: non-null host pointer.
            unsafe { *flags = action_flags };
        }

        let now = if time_stamp
            .mFlags
            .contains(AudioTimeStampFlags::HostTimeValid)
        {
            host_ticks_to_sec(time_stamp.mHostTime, self.timebase.0, self.timebase.1)
        } else {
            host_ticks_to_sec(host_now(), self.timebase.0, self.timebase.1)
        };
        if let Some(host) = self.host_callbacks.load() {
            // SAFETY: host callbacks are only valid inside render, which is
            // where this runs.
            let reading = unsafe { read_host(host) };
            if let Some(snapshot) =
                snapshot(reading, scratch.block, frames, scratch.sample_rate, now)
            {
                // A full ring means nobody is draining it; dropping keeps the
                // audio thread wait-free.
                let _ = scratch.transport.push(snapshot);
            }
        }

        if self.tap_enabled.load(Ordering::Acquire)
            && let Some(left) = io_buffers.first()
        {
            let right = io_buffers.get(1).unwrap_or(left);
            let (left, right) = (left.mData.cast::<f32>(), right.mData.cast::<f32>());
            // A full tap drops the whole block and counts it.
            let _ = scratch
                .tap
                .push(now, scratch.sample_rate, frames as usize, |frame| {
                    // SAFETY: every output buffer now holds `frames` samples.
                    unsafe { [*left.add(frame), *right.add(frame)] }
                });
        }

        self.call_render_notifies(
            action_flags | AudioUnitRenderActionFlags::UnitRenderAction_PostRender,
            time_stamp,
            bus,
            frames,
            io_data,
        );
        0
    }

    fn call_render_notifies(
        &self,
        mut flags: AudioUnitRenderActionFlags,
        time_stamp: &AudioTimeStamp,
        bus: u32,
        frames: u32,
        io_data: NonNull<AudioBufferList>,
    ) {
        for notify in self.render_notifies.load() {
            // SAFETY: the host registered this callback for this unit.
            unsafe {
                (notify.proc_)(
                    notify.user_data,
                    &mut flags,
                    time_stamp,
                    bus,
                    frames,
                    io_data.as_ptr(),
                );
            }
        }
    }
}

/// The buffers of a buffer list.
///
/// # Safety
///
/// `list` must be a valid list holding `mNumberBuffers` buffers.
unsafe fn buffers_mut<'a>(list: NonNull<AudioBufferList>) -> &'a mut [AudioBuffer] {
    let list = list.as_ptr();
    unsafe {
        let count = (*list).mNumberBuffers as usize;
        let first = ptr::addr_of_mut!((*list).mBuffers).cast::<AudioBuffer>();
        std::slice::from_raw_parts_mut(first, count)
    }
}

/// Points the scratch buffer list at the scratch samples, one channel per
/// buffer, and returns it.
///
/// # Safety
///
/// `scratch` must have been set up by `initialize`, and
/// `frames <= scratch.max_frames`.
unsafe fn scratch_list(scratch: &mut Scratch, frames: u32) -> NonNull<AudioBufferList> {
    let (channels, max_frames) = (scratch.channels, scratch.max_frames);
    let list = NonNull::new(scratch.list.as_mut_ptr().cast::<AudioBufferList>())
        .expect("vec pointers are non-null");
    unsafe {
        (*list.as_ptr()).mNumberBuffers = channels as u32;
        for (channel, buffer) in buffers_mut(list).iter_mut().enumerate() {
            *buffer = AudioBuffer {
                mNumberChannels: 1,
                mDataByteSize: frames * size_of::<f32>() as u32,
                mData: scratch
                    .samples
                    .as_mut_ptr()
                    .add(channel * max_frames as usize)
                    .cast(),
            };
        }
    }
    list
}
