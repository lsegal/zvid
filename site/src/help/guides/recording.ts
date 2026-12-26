import type { Guide } from "./types";

export const recording: Guide = {
  id: "recording",
  title: "Recording on the timeline",
  accent: "pink",
  summary:
    "Record camera and microphone takes, or MIDI, straight onto source tracks, in time with your session. Arm as many tracks as you have inputs and they all record in one pass.",
  sections: [
    {
      id: "quick",
      title: "Record a take",
      blocks: [
        { type: "video", id: "record-take" },
        {
          type: "steps",
          items: [
            "Click **+ Track** under Source Tracks to add an empty track, or use one you already have.",
            "Click the track's red record button to arm it.",
            "Click **Record armed tracks** in the transport. Playback starts at the playhead and the take grows on the timeline.",
            "Press **Record** again to stop recording and keep playing, or stop playback to end both.",
          ],
        },
        {
          type: "note",
          text: "Your browser asks for camera and microphone access the first time you open the Record tab or record. If you said no, allow it in the site settings and pick the input again.",
        },
      ],
    },
    {
      id: "inputs",
      title: "Choosing inputs",
      blocks: [
        { type: "h3", text: "The Record tab" },
        {
          type: "p",
          text: "Open **Record** in the toolbar (next to Sessions and Media) to set your default inputs. **Video** and **Audio** each offer **System default**, **None**, or a specific device, with a live camera preview and a level meter for the microphone. These choices belong to this computer, not to the session, so collaborators keep their own.",
        },
        {
          type: "figure",
          shot: "recording-record-tab",
          alt: "The Record tab with Video and Audio input menus, a live camera preview and a microphone level meter.",
          width: 520,
        },
        { type: "h3", text: "Per-track inputs" },
        {
          type: "p",
          text: "Select a source track and its **Record** device leads the FX panel, with its own arm button and **Video** and **Audio** menus. They start on **Default**, and picking a device or **None** overrides the default for that track only. That's how you record two cameras, or a camera on one track and a microphone on another, in the same pass. The device expands while the track is armed.",
        },
        {
          type: "figure",
          shot: "recording-device",
          alt: "An armed source track with its Record device open, showing camera and microphone menus, a camera preview and a level meter.",
        },
      ],
    },
    {
      id: "midi",
      title: "Recording MIDI",
      blocks: [
        {
          type: "p",
          text: "While **MIDI** is on in the top bar, the Record tab and each track's Record device start with a choice of what armed tracks record: **Video/Audio** or **MIDI**. The choice belongs to this browser, like your inputs. With MIDI off, the choice is hidden and recording always captures video and audio.",
        },
        {
          type: "list",
          items: [
            "**MIDI device** records from the device chosen in the MIDI device list, or from every device when none is chosen. Each device a take records from has its own light, so you can check it's sending before you start.",
            "**Computer keyboard** records the keys you type on: the home row (A to K) plays the white keys and the row above it the black keys, and Z and X shift the octave down and up. Choosing it turns on playing notes from the keyboard.",
            "**Quantize** snaps the start of each note to a grid as it lands, so the growing clip shows notes where they'll stay. Note lengths stay as you played them. Pick **Off**, or straight or triplet values from 1/4 down to 1/32 (1/4T, 1/8T and so on). With a grid on, the clip starts on the grid at or before the playhead.",
          ],
        },
        {
          type: "p",
          text: "Record behaves the same way as for video and audio. No camera or microphone is asked for. Every armed track gets a MIDI clip with the same notes, which play through the track's instrument, and the pass is a single **Record** undo step. While a MIDI pass runs, notes you play go to the recording rather than to an open piano roll.",
        },
        {
          type: "p",
          text: "Only notes that start during the pass are recorded. A key already down when recording starts adds no note, even if you let it go mid-pass. Keys still down when recording ends are kept: stopping playback, or pressing **Record** again, ends them at that point. Keys you play after Record is off still sound but aren't added.",
        },
        {
          type: "p",
          text: "A note that lands over an earlier note of the same pitch trims it, or replaces it if it covers it, just like placing notes in the piano roll. With a coarse grid, fast repeated presses of one key can snap onto the same step and merge, so a quick run of six presses at 1/4 may record as only three notes. Use a finer grid, or Off, for fast repeated notes.",
        },
        {
          type: "p",
          text: 'When you stop, the status bar reads "Recorded N MIDI clips." If you stopped before playing a note, nothing is added and it reads "Recording stopped before any notes were played."',
        },
      ],
    },
    {
      id: "transport",
      title: "How Record behaves",
      blocks: [
        {
          type: "table",
          compact: true,
          head: ["When you", "zvid"],
          rows: [
            [
              "Press Record while stopped",
              "Starts playback at the playhead and records every armed track.",
            ],
            [
              "Press Record while playing",
              "Joins playback where it is and starts recording.",
            ],
            [
              "Press Record while recording",
              "Stops recording and keeps playing.",
            ],
            [
              "Click or drag the ruler, or jump the playhead, while recording",
              "Stops recording and keeps playing from the new spot.",
            ],
            [
              "Stop playback, or press Space",
              "Ends playback and recording together.",
            ],
          ],
        },
        {
          type: "list",
          items: [
            "Record is disabled until at least one track is armed.",
            "Recording ignores the loop and keeps going until you stop. The timeline grows a bar at a time to make room.",
            "Arming is local to your browser. It isn't saved in the session or shared with collaborators, and deleting a track disarms it.",
            "Deleting a track while it records throws away its take in progress. When the pass ends, a notice says the track was deleted while recording. The other armed tracks keep their takes.",
          ],
        },
      ],
    },
    {
      id: "takes",
      title: "Takes",
      blocks: [
        {
          type: "p",
          text: "While you record, each armed track grows a clip from the playhead with a filmstrip from the camera, a waveform from the microphone and a red **REC** badge. The status light turns red and the Record button stays lit.",
        },
        {
          type: "figure",
          shot: "recording-live-take",
          alt: "A take recording on a source track: a red REC badge, a growing green filmstrip and waveform, and the red Record button lit in the transport.",
          caption:
            "A take in progress, recorded here from the browser's test camera.",
        },
        { type: "h3", text: "When you stop" },
        {
          type: "list",
          items: [
            "Each take is added to your media and placed on its track where recording started, replacing anything it overlaps, even on locked tracks.",
            'Takes are named after the track and the time, like "Source Track 1 2026-10-14 23.37.12".',
            "Files are recorded by your browser, usually as WebM with VP9 or VP8 video and Opus audio, then tidied up so they seek properly. No re-encoding happens.",
            "Everything from one pass is a single undo step, **Record**. Undo and Redo do nothing while a pass is recording or saving; stop recording first.",
            'The status bar shows "Saving N recordings…", then "Recorded N clips."',
            "A video or audio take runs as long as you actually recorded. If you change the tempo during a pass, the take covers however many bars that time spans at the tempo it's saved at.",
          ],
        },
      ],
    },
    {
      id: "troubleshooting",
      title: "If something goes wrong",
      blocks: [
        {
          type: "table",
          compact: true,
          head: ["Message", "What to do"],
          rows: [
            [
              '"…has no camera or microphone selected."',
              "Pick a Video or Audio input on the Record tab or the track's Record device.",
            ],
            [
              '"Couldn\'t record …: access to the camera or microphone was denied"',
              "Allow camera and microphone access in your browser's site settings.",
            ],
            [
              '"…isn\'t connected" or "…is in use by another app"',
              "Reconnect the device, or close the other app using it.",
            ],
            [
              '"This browser can\'t record from cameras or microphones."',
              "Use a current Chrome, Edge, Firefox or Safari.",
            ],
            [
              '"Stopped recording …"',
              "One device failed. The other armed tracks keep recording.",
            ],
            [
              '"Recording stopped before anything was captured."',
              "The pass ended before the browser handed over any media, usually because it was stopped right after it started. Record again and let it run.",
            ],
            [
              '"…: its track was deleted while recording."',
              "The track was deleted (or its creation undone) during the pass, so its take was thrown away. Leave armed tracks in place until you stop.",
            ],
            [
              '"Recording stopped before any notes were played."',
              "A MIDI pass ended with no notes. Check the device's light in the MIDI tab, or switch to **Computer keyboard**.",
            ],
            [
              '"Can\'t record MIDI: permission to use MIDI devices was denied."',
              "Allow MIDI access in your browser's site settings, or record from the computer keyboard.",
            ],
          ],
        },
        {
          type: "p",
          text: "A tab that's open read-only (because the session is open in another tab) won't record. Take over the session first. Want to film while Ableton Live plays instead? See [Ableton Live](../ableton/).",
        },
      ],
    },
  ],
};
