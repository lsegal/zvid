//! Saving and restoring the state through host `IBStream`s, and the
//! host's component handler.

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
    pub(super) unsafe fn set_state(&self, stream: *mut c_void) -> TResult {
        let Some(bytes) = (unsafe { read_stream(stream) }) else {
            return INVALID_ARGUMENT;
        };
        if bytes.is_empty() {
            return OK;
        }
        let parsed = std::str::from_utf8(&bytes)
            .map_err(|error| error.to_string())
            .and_then(|json| State::from_json(json).map_err(|error| error.to_string()));
        match parsed {
            Ok(state) => {
                *lock(&self.state) = state;
                log(&format!("restored state: {}", lock(&self.state).summary()));
                OK
            }
            Err(error) => {
                log(&format!("ignoring unreadable state: {error}"));
                FALSE
            }
        }
    }

    pub(super) unsafe fn get_state(&self, stream: *mut c_void) -> TResult {
        let json = lock(&self.state).to_json();
        if unsafe { write_stream(stream, json.as_bytes()) } {
            OK
        } else {
            FALSE
        }
    }

    pub(super) unsafe fn set_component_handler(&self, handler: *mut c_void) -> TResult {
        unsafe { self.handler.set(handler) };
        OK
    }
}

/// Reads a host `IBStream` to its end, or `None` for a null stream or one
/// larger than [`MAX_STATE_BYTES`].
unsafe fn read_stream(stream: *mut c_void) -> Option<Vec<u8>> {
    if stream.is_null() {
        return None;
    }
    let read = unsafe { vtbl::<IBStreamVtbl>(stream) }.read;
    let mut bytes = Vec::new();
    let mut chunk = vec![0u8; STREAM_CHUNK];
    loop {
        let mut count = 0;
        let result = unsafe {
            read(
                stream,
                chunk.as_mut_ptr().cast(),
                STREAM_CHUNK as i32,
                &mut count,
            )
        };
        let count = usize::try_from(count).unwrap_or(0).min(STREAM_CHUNK);
        bytes.extend_from_slice(&chunk[..count]);
        if bytes.len() > MAX_STATE_BYTES {
            return None;
        }
        if result != OK || count == 0 {
            return Some(bytes);
        }
    }
}

/// Writes all of `bytes` to a host `IBStream`.
unsafe fn write_stream(stream: *mut c_void, mut bytes: &[u8]) -> bool {
    if stream.is_null() {
        return false;
    }
    let write = unsafe { vtbl::<IBStreamVtbl>(stream) }.write;
    while !bytes.is_empty() {
        let len = bytes.len().min(STREAM_CHUNK);
        let mut written = 0;
        let result = unsafe {
            write(
                stream,
                bytes.as_ptr().cast_mut().cast(),
                len as i32,
                &mut written,
            )
        };
        let written = usize::try_from(written).unwrap_or(0).min(len);
        if result != OK || written == 0 {
            return false;
        }
        bytes = &bytes[written..];
    }
    true
}
