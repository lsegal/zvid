//! The queue between the capture and control threads and the recording
//! thread, and the stats they share.

use std::collections::VecDeque;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use super::{AudioBlock, FRAME_QUEUE, RecordStats, WARM_UP_BYTES, WARM_UP_FRAMES, lock};
use crate::frame::Frame;

pub(super) enum Item {
    Frame(Arc<Frame>),
    Audio(AudioBlock),
}

#[derive(Default)]
pub(super) struct QueueState {
    items: VecDeque<Item>,
    pub(super) frames: usize,
    frame_bytes: usize,
    audio_frames: usize,
    /// Set once the encoder is open and the start-up backlog has drained.
    pub(super) warm: bool,
    pub(super) stopping: bool,
}

pub(super) struct Shared {
    pub(super) queue: Mutex<QueueState>,
    pub(super) ready: Condvar,
    pub(super) stats: Mutex<RecordStats>,
    pub(super) audio_capacity: usize,
    pub(super) channels: usize,
}

impl Shared {
    pub(super) fn stats(&self) -> MutexGuard<'_, RecordStats> {
        lock(&self.stats)
    }

    pub(super) fn push_frame(&self, frame: Arc<Frame>) -> bool {
        let mut queue = lock(&self.queue);
        let room = if queue.warm {
            queue.frames < FRAME_QUEUE
        } else {
            queue.frames < WARM_UP_FRAMES && queue.frame_bytes + frame.data.len() <= WARM_UP_BYTES
        };
        let accepted = !queue.stopping && room;
        if accepted {
            queue.frames += 1;
            queue.frame_bytes += frame.data.len();
            queue.items.push_back(Item::Frame(frame));
        }
        drop(queue);
        let mut stats = self.stats();
        stats.frames_received += 1;
        if accepted {
            self.ready.notify_one();
        } else {
            stats.frames_dropped += 1;
        }
        accepted
    }

    pub(super) fn push_audio(&self, block: AudioBlock) -> bool {
        let frames = block.samples.len() / self.channels.max(1);
        let mut queue = lock(&self.queue);
        let accepted = !queue.stopping && queue.audio_frames + frames <= self.audio_capacity;
        if accepted {
            queue.audio_frames += frames;
            queue.items.push_back(Item::Audio(block));
        }
        drop(queue);
        if accepted {
            self.ready.notify_one();
        } else {
            self.stats().audio_blocks_dropped += 1;
        }
        accepted
    }

    /// Waits for the next item; `None` once stopping and drained.
    pub(super) fn pop(&self) -> Option<Item> {
        let mut queue = lock(&self.queue);
        loop {
            if let Some(item) = queue.items.pop_front() {
                match &item {
                    Item::Frame(frame) => {
                        queue.frames -= 1;
                        queue.frame_bytes -= frame.data.len();
                    }
                    Item::Audio(block) => {
                        queue.audio_frames -= block.samples.len() / self.channels.max(1)
                    }
                }
                return Some(item);
            }
            if queue.stopping {
                return None;
            }
            queue = self.ready.wait(queue).unwrap_or_else(|e| e.into_inner());
        }
    }
}
