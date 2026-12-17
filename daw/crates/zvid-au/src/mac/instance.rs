//! One AU instance: the `AudioComponentPlugInInterface` the host calls into,
//! and the selector handlers behind `Lookup`.
//!
//! ZVID Capture is a pass-through effect with no parameters. Input comes from
//! either a render callback or a connection to another unit, is copied to the
//! output unchanged, and, once the audio tap is taken, copied into the tap
//! for recording, timed by the render's `mHostTime`. Every render also reads
//! the host transport and pushes a snapshot into the transport ring. Both
//! match the VST3 component's, and, as there, a control thread started by
//! `Initialize` drains the transport ring into the take tracker and logs
//! transport changes.
//!
//! The render path is real-time safe: it takes no locks and allocates
//! nothing. Values the host sets while the unit runs (input source, host
//! callbacks, render notifications) are published through
//! [`Swap`], and the render scratch is only rebuilt by `Initialize`, which
//! hosts never call while rendering.

// Apple's constant names are used as match patterns.
#![allow(non_upper_case_globals)]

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

use super::control::{Control, Inputs};
use super::log::log;
use super::{class_info, view};
use crate::transport::{HostReading, host_ticks_to_sec, snapshot};

mod get_property;
mod host;
mod interface;
mod lifecycle;
mod property_info;
mod render;
mod set_property;
#[cfg(test)]
mod tests;

use host::timebase;
use interface::{close, lookup, open};

/// Private global property returning the [`AudioUnitInstance`] behind a unit,
/// so the Cocoa view can reach the instance it edits. IDs from 64000 up are
/// reserved for plugins.
pub const INSTANCE_PROPERTY: AudioUnitPropertyID = 64_000;
/// Most channels a stream format may carry.
pub const MAX_CHANNELS: usize = 16;
const DEFAULT_SAMPLE_RATE: f64 = 44_100.0;
const DEFAULT_CHANNELS: u32 = 2;
/// AudioToolbox's default slice size.
const DEFAULT_MAX_FRAMES: u32 = 1156;
const DEFAULT_PRESET_NAME: &str = "Untitled";
/// Returned when a handler panics, so the panic never unwinds into the host.
const PANIC_STATUS: i32 = kAudioUnitErr_CannotDoInCurrentContext;
/// Snapshots the transport ring holds, as in the VST3 component.
const TRANSPORT_CAPACITY: usize = 1024;
/// Stereo frames the audio tap holds: about 5 s at 48 kHz, as in the VST3
/// component.
const AUDIO_TAP_FRAMES: usize = 1 << 18;

/// The format of one bus. Always packed, native-endian, non-interleaved
/// 32-bit float linear PCM.
#[derive(Clone, Copy, Debug, PartialEq)]
struct Format {
    sample_rate: f64,
    channels: u32,
}

impl Format {
    fn description(self) -> AudioStreamBasicDescription {
        AudioStreamBasicDescription {
            mSampleRate: self.sample_rate,
            mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagsNativeFloatPacked | kAudioFormatFlagIsNonInterleaved,
            mBytesPerPacket: 4,
            mFramesPerPacket: 1,
            mBytesPerFrame: 4,
            mChannelsPerFrame: self.channels,
            mBitsPerChannel: 32,
            mReserved: 0,
        }
    }

    fn from_description(description: &AudioStreamBasicDescription) -> Option<Self> {
        let expected = Self {
            sample_rate: description.mSampleRate,
            channels: description.mChannelsPerFrame,
        };
        let supported = description.mSampleRate.is_finite()
            && description.mSampleRate > 0.0
            && (1..=MAX_CHANNELS as u32).contains(&description.mChannelsPerFrame)
            && *description == expected.description();
        supported.then_some(expected)
    }
}

/// Where the input bus pulls audio from.
#[derive(Clone, Copy)]
enum Input {
    None,
    Callback {
        proc_: RenderProc,
        user_data: *mut c_void,
    },
    Connection(AudioUnitConnection),
}

/// Settings that may only change while the unit is uninitialized.
#[derive(Clone, Copy)]
struct Config {
    input_format: Format,
    output_format: Format,
    max_frames: u32,
}

struct Preset {
    number: i32,
    name: Retained<NSString>,
}

/// `AudioUnitPropertyListenerProc` with a nullable user-data pointer, as
/// hosts may register one.
type ListenerProc = unsafe extern "C-unwind" fn(
    *mut c_void,
    AudioUnit,
    AudioUnitPropertyID,
    AudioUnitScope,
    AudioUnitElement,
);
/// `AURenderCallback` with a nullable user-data pointer.
type RenderProc = unsafe extern "C-unwind" fn(
    *mut c_void,
    *mut AudioUnitRenderActionFlags,
    *const AudioTimeStamp,
    u32,
    u32,
    *mut AudioBufferList,
) -> i32;

#[derive(Clone, Copy)]
struct Listener {
    property: AudioUnitPropertyID,
    proc_: ListenerProc,
    user_data: *mut c_void,
}

#[derive(Clone, Copy)]
struct RenderNotify {
    proc_: RenderProc,
    user_data: *mut c_void,
}

/// What render works with, set up by `Initialize`.
struct Scratch {
    channels: usize,
    max_frames: u32,
    sample_rate: f64,
    /// `channels * max_frames` samples the input is pulled into.
    samples: Vec<f32>,
    /// Backing store for an `AudioBufferList` with one buffer per channel,
    /// as `u64`s so it is aligned for the list's pointers.
    list: Vec<u64>,
    /// Counts render calls, so the control thread can tell adjacent
    /// snapshots from gaps.
    block: u64,
    transport: Producer<ProcessSnapshot>,
    tap: TapWriter,
}

/// One instance of ZVID Capture. Created by the factory and freed by `Close`.
#[repr(C)]
pub struct AudioUnitInstance {
    /// Must stay first: the host treats a pointer to the instance as a
    /// pointer to this interface.
    interface: AudioComponentPlugInInterface,
    unit: AtomicPtr<OpaqueAudioComponentInstance>,
    initialized: AtomicBool,
    config: Mutex<Config>,
    input: Swap<Input>,
    host_callbacks: Swap<Option<HostCallbackInfo>>,
    render_notifies: Swap<Vec<RenderNotify>>,
    /// Only `initialize` writes it, and only render reads it.
    scratch: UnsafeCell<Scratch>,
    state: Arc<Mutex<State>>,
    preset: Mutex<Preset>,
    listeners: Mutex<Vec<Listener>>,
    commands: Sender<Command>,
    /// Takes the control thread opens and closes, for the editor.
    takes: TakeFeed,
    /// What the Live companion last reported, kept current by the control
    /// thread, for the editor's record root.
    live: SharedLiveStatus,
    /// The control thread's inputs while no control thread owns them.
    inputs: Mutex<Option<Inputs>>,
    /// Runs while the unit is initialized.
    control: Mutex<Option<Control>>,
    tap_enabled: AtomicBool,
    audio_tap: Mutex<Option<AudioTap>>,
    last_render_error: AtomicI32,
    /// `BypassEffect`. The audio passes through either way; bypass only
    /// tells the host the effect is off, and recording continues.
    bypass: AtomicBool,
    /// `mach_timebase_info` ratio for converting host time to seconds.
    timebase: (u32, u32),
    /// What every editor this unit opens talks to, created with the first
    /// one.
    backend: OnceLock<Arc<dyn Backend>>,
    /// The instance's address while it is alive, for the backend to tell
    /// the host the state changed. Cleared, under the lock, before the
    /// instance is freed.
    alive: Arc<Mutex<usize>>,
}

impl AudioUnitInstance {
    pub(super) fn create() -> *mut Self {
        let (transport, transport_reader) = ring(TRANSPORT_CAPACITY);
        let (tap, tap_reader) = audio_tap(AUDIO_TAP_FRAMES);
        let (commands, command_reader) = mpsc::channel();
        let format = Format {
            sample_rate: DEFAULT_SAMPLE_RATE,
            channels: DEFAULT_CHANNELS,
        };
        Box::into_raw(Box::new(Self {
            interface: AudioComponentPlugInInterface {
                Open: open,
                Close: close,
                Lookup: lookup,
                reserved: ptr::null_mut(),
            },
            unit: AtomicPtr::new(ptr::null_mut()),
            initialized: AtomicBool::new(false),
            config: Mutex::new(Config {
                input_format: format,
                output_format: format,
                max_frames: DEFAULT_MAX_FRAMES,
            }),
            input: Swap::new(Input::None),
            host_callbacks: Swap::new(None),
            render_notifies: Swap::new(Vec::new()),
            scratch: UnsafeCell::new(Scratch {
                channels: 0,
                max_frames: 0,
                sample_rate: DEFAULT_SAMPLE_RATE,
                samples: Vec::new(),
                list: Vec::new(),
                block: 0,
                transport,
                tap,
            }),
            state: Arc::new(Mutex::new(State::default())),
            preset: Mutex::new(Preset {
                number: -1,
                name: NSString::from_str(DEFAULT_PRESET_NAME),
            }),
            listeners: Mutex::new(Vec::new()),
            commands,
            takes: TakeFeed::default(),
            live: SharedLiveStatus::default(),
            inputs: Mutex::new(Some(Inputs {
                transport: transport_reader,
                commands: command_reader,
            })),
            control: Mutex::new(None),
            tap_enabled: AtomicBool::new(false),
            audio_tap: Mutex::new(Some(tap_reader)),
            last_render_error: AtomicI32::new(0),
            bypass: AtomicBool::new(false),
            timebase: timebase(),
            backend: OnceLock::new(),
            alive: Arc::new(Mutex::new(0)),
        }))
    }

    /// The persisted plugin state, saved and restored through ClassInfo.
    pub fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }

    /// The backend this unit's editors share: the one the plugin binary
    /// registered (see [`zvid_daw_ui::register_backend`]), started when the
    /// first editor opens and shut down when the unit is closed.
    ///
    /// Starting it takes the [`AudioUnitInstance::take_changes`] receiver and
    /// the audio tap, which only happens once. An editor may open before
    /// `Initialize`: it lists and opens cameras right away, while its capture
    /// commands wait in [`AudioUnitInstance::commands`] and takes appear once
    /// the control thread runs.
    pub fn backend(&self) -> Arc<dyn Backend> {
        self.backend
            .get_or_init(|| {
                *lock(&self.alive) = ptr::from_ref(self) as usize;
                let alive = Arc::clone(&self.alive);
                instance_backend(HostLink {
                    state: self.shared_state(),
                    commands: self.commands(),
                    takes: self.take_changes(),
                    state_changed: Box::new(move || {
                        let instance = lock(&alive);
                        if *instance != 0 {
                            // SAFETY: `Drop` clears the address under this
                            // lock before the instance is freed.
                            let instance = unsafe { &*(*instance as *const Self) };
                            // Hosts save ClassInfo, so this tells them the
                            // set changed.
                            instance.notify(
                                kAudioUnitProperty_ClassInfo,
                                kAudioUnitScope_Global,
                                0,
                            );
                        }
                    }),
                    documents_root: RecordRoot::resolve_or_temp(None),
                    live: self.live.clone(),
                    audio: self.take_audio_tap(),
                })
            })
            .clone()
    }

    /// Where the capture layer sends [`Command::Arm`], [`Command::Disarm`],
    /// [`Command::FrameClock`], [`Command::Dimensions`] and
    /// [`Command::NextFile`]. Commands wait
    /// while the unit is not initialized and are applied once the control
    /// thread runs.
    pub fn commands(&self) -> Sender<Command> {
        self.commands.clone()
    }

    /// The persisted plugin state, shared with the editor backend.
    pub fn shared_state(&self) -> Arc<Mutex<State>> {
        Arc::clone(&self.state)
    }

    /// Receives each take the control thread opens or closes, replacing
    /// any earlier receiver.
    pub fn take_changes(&self) -> Receiver<TakeChange> {
        self.takes.subscribe()
    }

    /// Takes the reading end of the input-audio tap: blocks of stereo frames
    /// from the input bus (mono input is duplicated), each with the host
    /// time of its first frame (the render's `mHostTime`, as for transport
    /// snapshots) and the sample rate. Render only feeds the tap once it has
    /// been taken; later calls return `None`.
    pub fn take_audio_tap(&self) -> Option<AudioTap> {
        let tap = lock(&self.audio_tap).take();
        if tap.is_some() {
            self.tap_enabled.store(true, Ordering::Release);
        }
        tap
    }

    fn config(&self) -> Config {
        *lock(&self.config)
    }

    fn unit(&self) -> AudioUnit {
        self.unit.load(Ordering::Acquire)
    }

    fn is_initialized(&self) -> bool {
        self.initialized.load(Ordering::Acquire)
    }

    /// Calls the listeners registered for `id`.
    fn notify(&self, id: AudioUnitPropertyID, scope: AudioUnitScope, element: AudioUnitElement) {
        // Listeners may add or remove listeners, so call them unlocked.
        let listeners: Vec<Listener> = lock(&self.listeners)
            .iter()
            .filter(|listener| listener.property == id)
            .copied()
            .collect();
        for listener in listeners {
            // SAFETY: the host registered this callback for this unit.
            unsafe { (listener.proc_)(listener.user_data, self.unit(), id, scope, element) };
        }
    }
}

impl Drop for AudioUnitInstance {
    fn drop(&mut self) {
        // `Close` may come without `Uninitialize`. The control thread may
        // start the backend, so it stops first.
        self.stop_control();
        // Editors may outlive the unit; the capture must not.
        if let Some(backend) = self.backend.get() {
            backend.shutdown();
        }
        *lock(&self.alive) = 0;
    }
}

/// The instance behind `unit`, when `unit` is a ZVID Capture instance in
/// this process.
///
/// # Safety
///
/// `unit` must be a valid, open audio unit, and the returned reference must
/// not outlive it.
pub unsafe fn instance_from_unit<'a>(unit: AudioUnit) -> Option<&'a AudioUnitInstance> {
    let mut instance: *const AudioUnitInstance = ptr::null();
    let mut size = size_of::<*const AudioUnitInstance>() as u32;
    // SAFETY: `unit` is valid per the contract and `instance` holds `size`
    // bytes.
    let status = unsafe {
        AudioUnitGetProperty(
            NonNull::new(unit)?.as_ptr(),
            INSTANCE_PROPERTY,
            kAudioUnitScope_Global,
            0,
            NonNull::from(&mut instance).cast(),
            NonNull::from(&mut size),
        )
    };
    if status != 0 {
        return None;
    }
    // SAFETY: only our own GetProperty answers INSTANCE_PROPERTY, with a
    // pointer to the live instance.
    unsafe { instance.as_ref() }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
