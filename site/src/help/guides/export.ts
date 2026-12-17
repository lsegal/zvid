import type { Guide } from "./types";

export const exportGuide: Guide = {
  id: "export",
  title: "Export",
  accent: "lime",
  summary:
    "Render the finished video on your own machine with hardware encoding. No upload, no queue, and the audio matches what you heard in the preview.",
  sections: [
    {
      id: "dialog",
      title: "The Export dialog",
      blocks: [
        {
          type: "p",
          text: "Click **Export** in the top bar, or choose **File › Export › Video…**. The dialog opens with a live preview, a range strip and your output settings, all filled in from Session Settings. Changing them here affects only this export.",
        },
        {
          type: "figure",
          shot: "export-dialog",
          alt: "The Export dialog: a preview with its own transport, a range strip with In and Out markers over thumbnails and a waveform, and Output settings with resolution, frame rate, codec, quality, audio and file name.",
        },
        {
          type: "p",
          text: "A dot marks every setting you've changed from Session Settings, and **Reset to session settings** puts them back. Reopen Export for the same session and your last choices are still there, until the page reloads. After a reload, even of the same autosaved session, the dialog starts again from Session Settings and the default range.",
        },
      ],
    },
    {
      id: "range",
      title: "Choosing the range",
      blocks: [
        {
          type: "list",
          items: [
            "Drag the **In** and **Out** markers on the range strip. They snap to beats; hold [[Shift]] to snap to frames instead.",
            "Or type them: `mm:ss:ff`, `hh:mm:ss:ff`, `ss:ff` or plain seconds. **Reset range** goes back to the default.",
            "The last field of a timecode is frames, and must be below the frame rate: `0:30` is rejected at 15 fps but valid at 30. A typed value snaps to the nearest frame, and anything that doesn't parse quietly reverts to the previous value.",
            "In and Out always stay at least one frame apart. Typing In past Out, or Out before In, puts it one frame from the other marker. Out can go past the end of the content; the frames after it are black and silent.",
            "The markers are sliders, so [[Tab]] reaches them too. With one focused, [[←]] / [[→]] moves it by a beat and [[Shift]] + [[←]] / [[→]] by a frame.",
            "Click or drag anywhere else on the strip to scrub the preview playhead.",
            "Press [[I]] and [[O]] to set them at the playhead and [[Space]] to play. These keys type as usual while you're in a text field, such as the file name or a timecode.",
            "With an output dropdown focused, such as **Resolution**, **Frame rate**, **Video codec**, **Quality** or **Audio**, letters jump to a matching option instead of moving In or Out, and [[Space]] still plays without opening the list. Once a list is open, its keys stay in it: letters jump to an option and [[Space]] or [[Enter]] picks the highlighted one.",
            "[[Enter]] exports when focus isn't on a text field, button, dropdown or marker. On a focused dropdown it opens the list instead.",
            "The transport steps by frames, jumps to In and Out, and can loop the range.",
            "By default the range runs from the first clip to the session length, or the end of the last clip.",
            "In and Out keep their musical positions when you change the frame rate, so the timecode readout and frame count change with it.",
            "Timecode readouts count minutes past 60 instead of rolling into hours: an hour and a quarter in reads `75:00:00`, not `01:15:00:00`. Typed values can still use `hh:mm:ss:ff`.",
          ],
        },
        {
          type: "note",
          text: "At 23.976, 29.97 and 59.94 fps the timecode is non-drop and follows the clock. Frames are numbered from `00` within each real second, so most seconds hold 24, 30 or 60 frames and every so often one holds a frame fewer. At 29.97 fps, second 33 runs `00:33:00` to `00:33:28`, and the next frame is `00:34:00`. Typing a timecode back exactly as it's displayed puts In or Out on that same frame.",
        },
      ],
    },
    {
      id: "output",
      title: "Output settings",
      blocks: [
        {
          type: "table",
          compact: true,
          head: ["Setting", "Options"],
          rows: [
            [
              "Resolution",
              "1080p 16:9, 1080 × 1920 9:16, 1080 × 1080 1:1, 4K 16:9, 720p 16:9, or a custom width × height. Each side must be a whole, even number of pixels from 16 to 7680; otherwise the dialog shows `Enter a whole number of pixels.`, `Must be 16–7680 px.` or `Must be even for video encoders.`",
            ],
            [
              "Frame rate",
              "23.976, 24, 25, 29.97, 30, 50, 59.94 or 60 fps, plus the session's own rate when it is a custom one. A custom session rate can be anything from 1 to 240 fps.",
            ],
            [
              "Video codec",
              "**Auto** (HEVC, then AV1, then H.264, whichever your device can encode), H.264, HEVC, AV1, VP8 or VP9. Codecs your device can't encode are marked unsupported.",
            ],
            [
              "Quality",
              "Low, Medium, High or Custom. High is 12 Mbps at 1080p 30 fps and scales with size and frame rate; Medium is 60% of that and Low 35%. Custom takes a bitrate in Mbps, from 0.5 to 200 in steps of 0.5. Outside that range the dialog shows `Bitrate must be at least 0.5 Mbps.` or `Bitrate must be at most 200 Mbps.`",
            ],
            ["Audio", "128, 192, 256 or 320 kbps, at 44.1 or 48 kHz"],
            [
              "File name",
              "The session name, with the right extension for the codec. The extension always follows the codec, so `take.mp4` saves as `take.webm` under VP8 or VP9. The characters `/ : * ? \" < > | \\` become `-`, and a name that's only an extension saves as `zvid-session`.",
            ],
          ],
        },
        {
          type: "table",
          compact: true,
          head: ["Codec", "File"],
          rows: [
            [
              "Auto, H.264, HEVC, AV1",
              "MP4 with AAC audio, plus a cover thumbnail from about one second in",
            ],
            ["VP8, VP9", "WebM with Opus audio at 48 kHz"],
          ],
        },
        {
          type: "p",
          text: "Under the settings, zvid estimates the file size and shows the duration and frame count. The estimate comes from the target bitrate and is an upper bound: simple content can come out far smaller, sometimes kilobytes where the estimate says hundreds of megabytes.",
        },
        {
          type: "note",
          text: "At 23.976, 29.97 and 59.94 fps a frame is a little longer than at 24, 30 or 60, so the file runs slightly longer than the range does on the timeline. 8 beats at 120 bpm is 4 seconds, and exports as 120 frames at 29.97 fps: 4.004 seconds.",
        },
      ],
    },
    {
      id: "rendering",
      title: "While it renders",
      blocks: [
        {
          type: "p",
          text: "Click **Export**. In the browser you choose where to save first (or the file downloads, if your browser can't ask). The dialog then shows each step (preparing audio, rendering frames, writing the file) with a progress bar and time left.",
        },
        {
          type: "list",
          items: [
            "**Run in background** hides the dialog and the export keeps going. So does pressing [[Esc]] or clicking outside. The status bar shows the progress, and a notice with **View** appears when it's done.",
            "**Cancel export** asks before stopping.",
            "zvid exports a snapshot of the session from when you started, so you can keep editing. Changes made during the export aren't in the file.",
            "One export runs at a time. In the desktop app, **Reveal file** shows the finished video in your file manager.",
          ],
        },
      ],
    },
    {
      id: "whats-rendered",
      title: "What gets rendered",
      blocks: [
        {
          type: "list",
          items: [
            "**Picture**: the layers with all their effects. If there are no layer clips yet, the source tracks render as layers.",
            "A layer or source track hidden with its eye is left out of the picture, though a hidden layer still works as another layer's Mask. Hiding doesn't mute, so its sound is still in the mix.",
            "**Sound**: the full audio mix over the range, in stereo, through the same processing as the preview. See [Audio and mixing](../audio/#signal-flow).",
            "Preview volume and mute never affect the export.",
            "A session with no clips, on its layers or its source tracks, has nothing to render and can't be exported. **Export** says `Open a session or import media before exporting.` in the status bar instead of opening the dialog.",
          ],
        },
        {
          type: "note",
          text: "MP4 export needs an H.264, HEVC or AV1 encoder and an AAC encoder in your browser. If one's missing, choose VP8 or VP9 for WebM, or try a current version of Chrome or Edge.",
        },
      ],
    },
    {
      id: "scripted",
      title: "Exporting from a script",
      blocks: [
        {
          type: "p",
          text: 'Agents and scripts drive zvid through `window.zvid`. `window.zvid.call("export_video")` exports the session with its Session Settings and resolves once the file is written.',
        },
        {
          type: "list",
          items: [
            "Pass both `startBeats` and `endBeats` to export part of the session. The range is in beats, not timecode; leave both out for the default range.",
            "`destination` picks where the file goes: `memory` (the default) returns a `blob:` URL to fetch from the page, `download` saves it through the browser's downloads, and `path`, in the desktop app only, writes it to the absolute `path` you pass.",
            "To change the codec or other output settings, change the session's with `update_session` first.",
            "A session with nothing to render fails with `The session has nothing to export.`",
          ],
        },
      ],
    },
    {
      id: "project",
      title: "Exporting the project",
      blocks: [
        {
          type: "p",
          text: "**File › Export › Project…** saves the session itself as a `.zvd` archive, optionally with its media, to open on another computer. See [Project files](../collaboration/#files).",
        },
      ],
    },
  ],
};
