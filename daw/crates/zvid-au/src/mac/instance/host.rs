//! Reading the host transport through its callbacks, and the Mach host
//! clock.

use objc2_audio_toolbox::HostCallbackInfo;

use crate::transport::HostReading;

/// Reads the transport through whichever host callbacks are set.
///
/// # Safety
///
/// Must be called inside the render call, with callbacks the host set.
pub(super) unsafe fn read_host(host: &HostCallbackInfo) -> HostReading {
    let mut reading = HostReading::default();
    let user = host.hostUserData;
    let (mut playing, mut recording, mut changed, mut cycling) = (0u8, 0u8, 0u8, 0u8);
    let (mut sample, mut cycle_start, mut cycle_end) = (0f64, 0f64, 0f64);
    let transport = unsafe {
        if let Some(proc_) = host.transportStateProc2 {
            Some(proc_(
                user,
                &mut playing,
                &mut recording,
                &mut changed,
                &mut sample,
                &mut cycling,
                &mut cycle_start,
                &mut cycle_end,
            ))
        } else {
            host.transportStateProc.map(|proc_| {
                proc_(
                    user,
                    &mut playing,
                    &mut changed,
                    &mut sample,
                    &mut cycling,
                    &mut cycle_start,
                    &mut cycle_end,
                )
            })
        }
    };
    if transport == Some(0) {
        reading.playing = Some(playing != 0);
        // Only `transportStateProc2` reports recording.
        reading.recording = host.transportStateProc2.map(|_| recording != 0);
        reading.cycling = Some(cycling != 0);
        reading.sample_in_timeline = Some(sample);
    }
    if let Some(proc_) = host.beatAndTempoProc {
        let (mut beat, mut tempo) = (0f64, 0f64);
        if unsafe { proc_(user, &mut beat, &mut tempo) } == 0 {
            reading.beat = Some(beat);
            reading.tempo = Some(tempo);
        }
    }
    if let Some(proc_) = host.musicalTimeLocationProc {
        let (mut offset, mut numerator, mut denominator, mut downbeat) = (0u32, 0f32, 0u32, 0f64);
        let status = unsafe {
            proc_(
                user,
                &mut offset,
                &mut numerator,
                &mut denominator,
                &mut downbeat,
            )
        };
        if status == 0 {
            reading.time_signature = Some([numerator.round() as u32, denominator]);
        }
    }
    reading
}

#[repr(C)]
struct MachTimebaseInfo {
    numer: u32,
    denom: u32,
}

unsafe extern "C" {
    fn mach_timebase_info(info: *mut MachTimebaseInfo) -> i32;
    fn mach_absolute_time() -> u64;
}

pub(super) fn timebase() -> (u32, u32) {
    let mut info = MachTimebaseInfo { numer: 1, denom: 1 };
    // SAFETY: `info` is a valid out-pointer.
    if unsafe { mach_timebase_info(&mut info) } != 0 || info.denom == 0 {
        return (1, 1);
    }
    (info.numer, info.denom)
}

pub(super) fn host_now() -> u64 {
    // SAFETY: no preconditions.
    unsafe { mach_absolute_time() }
}
