    use super::*;

    fn has_control(instance: &AudioUnitInstance) -> bool {
        lock(&instance.control).is_some()
    }

    #[test]
    fn control_thread_follows_initialize_and_uninitialize() {
        // SAFETY: `create` returns a fresh box, freed at the end as `Close`
        // would.
        let instance = unsafe { Box::from_raw(AudioUnitInstance::create()) };
        assert!(!has_control(&instance));
        assert_eq!(instance.initialize(), 0);
        assert!(has_control(&instance));
        assert!(lock(&instance.inputs).is_none());
        // A second Initialize doesn't start a second thread.
        assert_eq!(instance.initialize(), 0);
        assert!(has_control(&instance));

        // SAFETY: nothing renders in this test.
        let scratch = unsafe { &mut *instance.scratch.get() };
        assert!(scratch.transport.push(ProcessSnapshot {
            block: 1,
            playing: true,
            ..ProcessSnapshot::default()
        }));

        assert_eq!(instance.uninitialize(), 0);
        assert!(!has_control(&instance));
        // The control thread drained the ring before handing it back.
        assert_eq!(
            lock(&instance.inputs).as_mut().unwrap().transport.pop(),
            None
        );
        // Extra Uninitializes are harmless, and the thread restarts.
        assert_eq!(instance.uninitialize(), 0);
        assert_eq!(instance.initialize(), 0);
        assert!(has_control(&instance));
        // Closing without Uninitialize stops the thread too.
        drop(instance);
    }

    static CLASS_INFO_CHANGES: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

    unsafe extern "C-unwind" fn count_class_info(
        _user_data: *mut c_void,
        _unit: AudioUnit,
        id: AudioUnitPropertyID,
        _scope: AudioUnitScope,
        _element: AudioUnitElement,
    ) {
        assert_eq!(id, kAudioUnitProperty_ClassInfo);
        CLASS_INFO_CHANGES.fetch_add(1, Ordering::Relaxed);
    }

    #[test]
    fn takes_land_in_the_state_and_notify_class_info_listeners() {
        // SAFETY: as above.
        let instance = unsafe { Box::from_raw(AudioUnitInstance::create()) };
        lock(&instance.listeners).push(Listener {
            property: kAudioUnitProperty_ClassInfo,
            proc_: count_class_info,
            user_data: ptr::null_mut(),
        });
        instance
            .commands()
            .send(Command::Arm {
                capture: zvid_daw_core::Capture {
                    filename: "video-01-9-25-20-36-12-0.mp4".to_string(),
                    record_root: zvid_daw_core::RecordRootKind::Documents,
                    dimensions: [1280, 720],
                    fps: [30, 1],
                    camera: "Cam".to_string(),
                    created_at: "2026-09-25T20:36:12Z".to_string(),
                },
                at: 1.0,
            })
            .unwrap();
        assert_eq!(instance.initialize(), 0);

        // SAFETY: nothing renders in this test.
        let scratch = unsafe { &mut *instance.scratch.get() };
        let reading = |playing, seconds: f64| HostReading {
            playing: Some(playing),
            sample_in_timeline: Some(seconds * 48_000.0),
            tempo: Some(120.0),
            time_signature: Some([4, 4]),
            ..HostReading::default()
        };
        // Play from 8 s for 1 s of host time, then stop.
        for (block, (playing, song, host)) in [
            (true, 8.0, 3.0),
            (true, 8.5, 3.5),
            (true, 9.0, 4.0),
            (false, 9.0, 4.01),
        ]
        .into_iter()
        .enumerate()
        {
            let snapshot = snapshot(reading(playing, song), block as u64, 512, 48_000.0, host);
            assert!(scratch.transport.push(snapshot.unwrap()));
        }
        instance
            .commands()
            .send(Command::Disarm { at: 5.0 })
            .unwrap();

        // Uninitialize drains everything before it returns.
        assert_eq!(instance.uninitialize(), 0);
        let state = instance.state().clone();
        assert_eq!(state.recordings.len(), 1);
        let take = &state.recordings[0];
        assert_eq!(take.transport_start_sec, Some(8.0));
        assert_eq!(take.file_offset_sec, 2.0);
        assert!((take.duration_sec - 1.01).abs() < 1e-9);
        assert_eq!(take.frame_start, 240 - 60);
        assert!(CLASS_INFO_CHANGES.load(Ordering::Relaxed) >= 1);
        // The saved ClassInfo carries the take.
        let saved = class_info::save(&instance.state(), &NSString::from_str("Default"));
        let restored = class_info::restore(&saved).unwrap();
        assert_eq!(restored.state.unwrap(), state);
    }
