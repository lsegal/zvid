//! The ZVID Capture component: one COM object that is the `IComponent`, the
//! `IAudioProcessor` and the `IEditController`, a single-component effect.
//! `IComponent::getControllerClassId` returns the component's own class ID,
//! so no `IConnectionPoint` is needed.
//!
//! The object starts with one vtable pointer per interface. An interface
//! pointer handed to the host points at that interface's vtable field, and
//! each method subtracts the field's offset to find the object.
//!
//! `process()` is real-time safe: it copies audio, pushes a transport
//! snapshot and, once the tap is taken, timed input audio into lock-free
//! rings, and
//! never allocates, locks, does I/O or logs. A control thread started by
//! `initialize` drains the transport ring and the capture layer's
//! [`Command`]s into the take log, which appends every take to the plugin
//! state as it opens, and tells the host the state changed. It also logs
//! transport changes, and arms and disarms the capture as Live's record
//! buttons turn on and off when the optional Live companion script is
//! running.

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

mod control;
mod controller;
mod host_handler;
mod process;
mod state;
mod vtables;

use control::{start_control, stop_control};
use controller::CONTROLLER_VTBL;
use host_handler::HostHandler;
use vtables::{COMPONENT_VTBL, PROCESSOR_VTBL, REQUIREMENTS_VTBL};

/// Snapshots the transport ring holds: about ten seconds of 512-sample
/// blocks at 48 kHz, far more than the control thread lets queue up.
const TRANSPORT_CAPACITY: usize = 1024;
/// Stereo frames the audio tap holds: about 5 s at 48 kHz.
const AUDIO_TAP_FRAMES: usize = 1 << 18;
/// How often the control thread drains the transport ring.
const CONTROL_INTERVAL: Duration = Duration::from_millis(10);
/// Largest state `setState` accepts.
const MAX_STATE_BYTES: usize = 64 << 20;
/// Chunk size for reading and writing host streams.
const STREAM_CHUNK: usize = 16 << 10;

const COMPONENT: usize = offset_of!(Component, component_vtbl);
const PROCESSOR: usize = offset_of!(Component, processor_vtbl);
const CONTROLLER: usize = offset_of!(Component, controller_vtbl);
const REQUIREMENTS: usize = offset_of!(Component, requirements_vtbl);

/// Fields only `process()` touches. VST3 calls `process()` from one thread
/// at a time, so they need no synchronization.
struct AudioThread {
    block: u64,
    transport: Producer<ProcessSnapshot>,
    tap: TapWriter,
}

/// What the control thread reads from.
struct ControlInputs {
    transport: Consumer<ProcessSnapshot>,
    commands: Receiver<Command>,
}

struct Control {
    stop: Arc<AtomicBool>,
    thread: JoinHandle<ControlInputs>,
}

#[derive(Default)]
struct Lifecycle {
    /// Unbalanced `initialize` calls. The host may initialize the component
    /// and controller sides separately, even though they are one object.
    initialized: u32,
    control: Option<Control>,
    /// The control thread's inputs while no control thread owns them.
    inputs: Option<ControlInputs>,
}

#[repr(C)]
pub struct Component {
    component_vtbl: &'static IComponentVtbl,
    processor_vtbl: &'static IAudioProcessorVtbl,
    controller_vtbl: &'static IEditControllerVtbl,
    requirements_vtbl: &'static IProcessContextRequirementsVtbl,
    refs: AtomicU32,
    lifecycle: Mutex<Lifecycle>,
    state: Arc<Mutex<State>>,
    handler: Arc<HostHandler>,
    commands: Sender<Command>,
    /// Takes the control thread opens and closes, for the editor.
    takes: TakeFeed,
    /// What the Live companion last reported, kept current by the control
    /// thread, for the editor's record root.
    live: SharedLiveStatus,
    tap_enabled: AtomicBool,
    audio_tap: Mutex<Option<AudioTap>>,
    /// The sample rate from `setupProcessing` as `f64` bits, for blocks
    /// without a process context.
    sample_rate: AtomicU64,
    audio: UnsafeCell<AudioThread>,
    /// What every editor this instance opens talks to, created with the
    /// first one.
    backend: OnceLock<Arc<dyn Backend>>,
}

impl Component {
    /// Allocates a component holding one reference.
    pub fn create() -> *mut Component {
        let (transport, transport_reader) = ring(TRANSPORT_CAPACITY);
        let (commands, command_reader) = mpsc::channel();
        let (tap, tap_reader) = audio_tap(AUDIO_TAP_FRAMES);
        Box::into_raw(Box::new(Component {
            component_vtbl: &COMPONENT_VTBL,
            processor_vtbl: &PROCESSOR_VTBL,
            controller_vtbl: &CONTROLLER_VTBL,
            requirements_vtbl: &REQUIREMENTS_VTBL,
            refs: AtomicU32::new(1),
            lifecycle: Mutex::new(Lifecycle {
                inputs: Some(ControlInputs {
                    transport: transport_reader,
                    commands: command_reader,
                }),
                ..Lifecycle::default()
            }),
            state: Arc::new(Mutex::new(State::default())),
            handler: Arc::new(HostHandler::default()),
            commands,
            takes: TakeFeed::default(),
            live: SharedLiveStatus::default(),
            tap_enabled: AtomicBool::new(false),
            audio_tap: Mutex::new(Some(tap_reader)),
            sample_rate: AtomicU64::new(0),
            audio: UnsafeCell::new(AudioThread {
                block: 0,
                transport,
                tap,
            }),
            backend: OnceLock::new(),
        }))
    }

    /// Creates a component and returns its `iid` interface in `obj`, as
    /// `IPluginFactory::createInstance` does.
    ///
    /// # Safety
    /// `iid` must be null or point to 16 bytes; `obj` must be null or
    /// writable.
    pub unsafe fn create_instance(iid: *const c_void, obj: *mut *mut c_void) -> TResult {
        let component = Self::create();
        unsafe {
            let result = (*component).query_interface(iid.cast(), obj);
            Self::release(component);
            result
        }
    }

    /// The persisted state.
    pub fn state(&self) -> MutexGuard<'_, State> {
        lock(&self.state)
    }

    /// Where the capture layer sends [`Command::Arm`], [`Command::Disarm`],
    /// [`Command::FrameClock`], [`Command::Dimensions`] and
    /// [`Command::NextFile`]. Commands wait
    /// while the component is not initialized and are applied once the control
    /// thread runs.
    pub fn commands(&self) -> Sender<Command> {
        self.commands.clone()
    }

    /// The persisted state, shared with the editor backend.
    pub fn shared_state(&self) -> Arc<Mutex<State>> {
        Arc::clone(&self.state)
    }

    /// Receives each take the control thread opens or closes, replacing
    /// any earlier receiver.
    pub fn take_changes(&self) -> Receiver<TakeChange> {
        self.takes.subscribe()
    }

    /// Takes the reading end of the input-audio tap: blocks of stereo frames
    /// from the main input bus (mono input is duplicated), each with the
    /// host time of its first frame, taken at the start of `process()` as
    /// for transport snapshots, and the sample rate. `process()` only feeds
    /// the tap once it has been taken; later calls return `None`.
    pub fn take_audio_tap(&self) -> Option<AudioTap> {
        let tap = lock(&self.audio_tap).take();
        if tap.is_some() {
            self.tap_enabled.store(true, Ordering::Release);
        }
        tap
    }

    /// The backend this instance's editors share: the one the plugin binary
    /// registered (see [`zvid_daw_ui::register_backend`]), started when the
    /// first editor opens and shut down with the instance.
    ///
    /// Starting it takes the [`Component::take_changes`] receiver and the audio
    /// tap, which only happens once. An editor may open before `initialize`: it
    /// lists and opens cameras right away, while its capture commands wait in
    /// [`Component::commands`] and takes appear once the control thread runs.
    pub fn backend(&self) -> Arc<dyn Backend> {
        self.backend
            .get_or_init(|| {
                let handler = Arc::clone(&self.handler);
                instance_backend(HostLink {
                    state: self.shared_state(),
                    commands: self.commands(),
                    takes: self.take_changes(),
                    state_changed: Box::new(move || handler.state_changed()),
                    documents_root: RecordRoot::resolve_or_temp(None),
                    live: self.live.clone(),
                    audio: self.take_audio_tap(),
                })
            })
            .clone()
    }

    unsafe fn query_interface(&self, iid: *const Tuid, obj: *mut *mut c_void) -> TResult {
        if obj.is_null() {
            return INVALID_ARGUMENT;
        }
        let offset = match unsafe { read_tuid(iid.cast()) } {
            Some(FUNKNOWN_IID | IPLUGIN_BASE_IID | ICOMPONENT_IID) => COMPONENT,
            Some(IAUDIO_PROCESSOR_IID) => PROCESSOR,
            Some(IEDIT_CONTROLLER_IID) => CONTROLLER,
            Some(IPROCESS_CONTEXT_REQUIREMENTS_IID) => REQUIREMENTS,
            _ => {
                unsafe { *obj = ptr::null_mut() };
                return NO_INTERFACE;
            }
        };
        self.add_ref();
        unsafe { *obj = ptr::from_ref(self).byte_add(offset).cast_mut().cast() };
        OK
    }

    fn add_ref(&self) -> u32 {
        self.refs.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// # Safety
    /// `this` must come from [`Component::create`] and own a reference.
    unsafe fn release(this: *const Component) -> u32 {
        let remaining = unsafe { (*this).refs.fetch_sub(1, Ordering::Release) } - 1;
        if remaining == 0 {
            fence(Ordering::Acquire);
            drop(unsafe { Box::from_raw(this.cast_mut()) });
        }
        remaining
    }

    fn initialize(&self) -> TResult {
        let mut lifecycle = lock(&self.lifecycle);
        lifecycle.initialized += 1;
        if lifecycle.initialized == 1
            && let Some(inputs) = lifecycle.inputs.take()
        {
            lifecycle.control = start_control(
                ptr::from_ref(self) as usize,
                inputs,
                Arc::clone(&self.state),
                self.takes.clone(),
                self.live.clone(),
                Arc::clone(&self.handler),
            );
        }
        OK
    }

    fn terminate(&self) -> TResult {
        let mut lifecycle = lock(&self.lifecycle);
        if lifecycle.initialized == 0 {
            return OK;
        }
        lifecycle.initialized -= 1;
        if lifecycle.initialized == 0 {
            stop_control(&mut lifecycle);
            drop(lifecycle);
            unsafe { self.set_component_handler(ptr::null_mut()) };
        }
        OK
    }
}

impl Drop for Component {
    fn drop(&mut self) {
        // The control thread may start the backend, so it stops first.
        stop_control(self.lifecycle.get_mut().unwrap_or_else(|e| e.into_inner()));
        // Editors may outlive the instance; the capture must not.
        if let Some(backend) = self.backend.get() {
            backend.shutdown();
        }
        unsafe { self.set_component_handler(ptr::null_mut()) };
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

// Vtable thunks. Each receives the interface pointer the host holds and
// finds the component from the interface's field offset.

unsafe fn this<'a, const OFFSET: usize>(this: *mut c_void) -> &'a Component {
    unsafe { &*this.byte_sub(OFFSET).cast::<Component>() }
}

#[cfg(test)]
mod tests;
