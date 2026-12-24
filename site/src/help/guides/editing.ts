import type { Guide } from "./types";

export const editing: Guide = {
  id: "editing",
  title: "Editing and the timeline",
  accent: "amber",
  summary:
    "zvid splits your session into **Source Tracks**, where your material lives, and **Layers**, where you arrange windows onto it. Everything else, from range edits to the randomize wand, builds on that idea.",
  sections: [
    {
      id: "model",
      title: "Source Tracks and Layers",
      blocks: [
        {
          type: "figure",
          shot: "editing-overview",
          alt: "The zvid editor with the MIDI sample open: numbered layers at the top, source tracks below, the Audio row at the bottom and the preview on the right.",
          caption:
            "The MIDI sample: **Layers** at the top build the picture, **Source Tracks** below hold the material, and the **Audio** row at the bottom shows the mix.",
        },
        {
          type: "p",
          text: "**Source Tracks** hold your session's media, recordings and MIDI as source clips. Importing or recording puts material here, and each track has a number key (1–9) you'll use to arrange from it. Tracks pick their colors automatically, cycling through the palette in order.",
        },
        {
          type: "p",
          text: "**Layers** hold the arrangement. A layer clip is a **window onto a source track's time**, not a copy of one clip: it plays whatever the track holds in that window, piece by piece, and shows nothing where the track is empty. Layer 1 draws on top, and a new session starts with a single empty Layer 1.",
        },
        {
          type: "note",
          tone: "tip",
          text: "Because layer clips are windows, you can move, trim or replace source clips and your cut stays put. Only what the windows show changes.",
        },
        { type: "h3", text: "Overlaps" },
        {
          type: "p",
          text: "A layer shows one clip at a time. Placing, moving, pasting or committing a clip over others replaces what it covers. The same is true inside a source track: the later source clip wins.",
        },
        { type: "h3", text: "Showing and hiding" },
        {
          type: "list",
          items: [
            'Collapse the whole Layers or Source Tracks section with its header toggle. A collapsed Layers section reads "N layers hidden".',
            "Drag the separator under a row's label to resize it, up to four times its default height. Drag it up as far as it goes, or double-click the row's header (its number badge or empty space; double-clicking the name renames it), to collapse the row. Double-click the header again to expand it to the height it had before it collapsed, or drag the separator back down.",
            "Row heights are part of the view, not the session: they aren't saved with it.",
            "The **Audio** row at the bottom draws the mix. Double-click its label to collapse it; see [Audio and mixing](../audio/#metering).",
          ],
        },
      ],
    },
    {
      id: "clips",
      title: "Kinds of clips",
      blocks: [
        {
          type: "table",
          compact: true,
          head: ["Clip", "What it is", "How to make one"],
          rows: [
            [
              "Media",
              "Video, audio, images, animated GIF/WebP, Lottie `.json` and dotLottie `.lottie`.",
              "**File › Import Media**, or drop files on a source track.",
            ],
            [
              "MIDI",
              "Notes that play through an instrument on the clip.",
              "Right-click empty space on a source track › **Add MIDI Clip**.",
            ],
            [
              "Text",
              "A title with its own Text device. Double-click it in the preview to type.",
              "Selection menu › **Insert Text Clip**, or layer menu › **Insert text at playhead**.",
            ],
            [
              "Fill",
              "A solid or gradient color, painted by its Color device.",
              "Selection menu › **Insert Fill Clip**.",
            ],
            [
              "FX",
              "No picture of its own: its effects change everything beneath it while it plays. Shows an **FX** badge.",
              "Selection menu › **Insert FX Clip**, or layer menu › **Insert FX clip at playhead**.",
            ],
          ],
        },
        {
          type: "p",
          text: '**Insert Fill Clip**, **Insert Text Clip** and **Insert FX Clip** in the selection menu fill the selected range. Like a committed window or a paste, the new clip replaces whatever the layer already holds in that range: clips it covers are trimmed or split around it. Clips inserted "at playhead" from the layer menu are four bars long. A new MIDI clip is up to one bar long, starts at the pointer (snapped to the grid when Snap is on; with Snap off it starts exactly at the pointer), ends where the next clip begins, and comes with a Synth and a Gain ready to play. Right-clicking on or inside an existing clip can\'t add one there: the status bar shows "A MIDI clip can\'t start inside another clip." See [Instruments and MIDI](../audio/#instruments) for the piano roll.',
        },
        { type: "h3", text: "Clip properties" },
        {
          type: "p",
          text: "Selecting a source clip shows its **Clip** properties at the start of the FX panel: **Start**, **Length** and **Offset**. MIDI clips add **MIDI Length**, **Start Marker**, **Loop** and its **Loop Start** and **Loop End**, all in bars.beats.",
        },
      ],
    },
    {
      id: "selecting",
      title: "Selecting",
      blocks: [
        {
          type: "table",
          compact: true,
          head: ["To", "Do this"],
          rows: [
            ["Select a clip", "Click it. Selecting never moves the playhead."],
            [
              "Add or remove clips",
              "[[Shift]]-click. Layer clips and source clips can be mixed in one selection.",
            ],
            [
              "Select and jump to it",
              "[[⌘/Ctrl]]-click a layer clip. The playhead moves to its start.",
            ],
            [
              "Select a time range",
              "Drag across empty space on a layer. Double-click empty space to select whole grid cells from the grid line at or before the pointer: as many as it takes to be at least 64 px wide on screen, so both edges stay easy to grab. At 100% zoom that's five eighth-note cells (2.5 beats).",
            ],
            [
              "Select by box",
              "Drag from empty space on a source track (Shift adds), or drag a range selection off its layer. Every clip the box touches is selected.",
            ],
            [
              "Pick a layer",
              "Click its header, or use [[↑]] and [[↓]] when no clip is selected.",
            ],
            ["Clear", "Press [[Esc]], or click empty space."],
          ],
        },
        {
          type: "p",
          text: 'A range selection shows as a dashed box reading "Press 1-9 to commit". Drag its body to move it or its edges to resize it. Releasing a click without dragging just moves the playhead. A selection has to start on empty space, since dragging on a clip moves the clip, but once made it can be dragged or stretched over existing clips. That\'s how to get **Insert Fill Clip**, **Insert Text Clip**, **Insert FX Clip** or **Delete** over a clip.',
        },
        {
          type: "figure",
          shot: "editing-selection",
          alt: "A dashed range selection on a layer with its right-click menu open, showing Insert Track and its list of source tracks.",
          caption:
            "Right-click a range selection for **Selection actions**. **Insert Track** lists every source track with its number key.",
          width: 720,
        },
      ],
    },
    {
      id: "arranging",
      title: "Arranging",
      blocks: [
        { type: "h3", text: "Commit a window with 1–9" },
        {
          type: "p",
          text: "The fastest way to cut: select a range on a layer and press a number key. zvid drops a window onto that range showing source track N at the same time. Do it again on the next range with another key, and you're cutting between cameras like a switcher. **Insert Track** in the selection menu does the same thing. Where a track has no footage anywhere in the selection, its **Insert Track** row is disabled and its key is refused too, with the status `Source layer N has no clip near this selection yet.` A selection that only partly overlaps the track's footage still commits.",
        },
        {
          type: "steps",
          items: [
            "Drag across a stretch of Layer 1 to select it.",
            "Press [[1]] to fill it with source track 1, [[2]] for track 2, and so on.",
            "Select the next stretch and press another number.",
          ],
        },
        { type: "h3", text: "Send a whole source clip" },
        {
          type: "p",
          text: "[[⌘/Ctrl]]-click a source clip to drop it onto the arrangement at the same song position, on the last layer with room, or a new layer if none has. Or right-click it › **Copy to layer** and pick **Auto (last free layer)**, a specific layer, or **New layer**.",
        },
        {
          type: "figure",
          shot: "editing-copy-to-layer",
          alt: "A source clip's right-click menu with Copy to layer open, listing Auto (last free layer), each layer and New layer.",
          width: 640,
        },
        { type: "h3", text: "Edit clips" },
        {
          type: "table",
          compact: true,
          head: ["Edit", "How"],
          rows: [
            [
              "Move",
              "Drag a clip across time or onto another layer. Every selected clip moves together; source clips move in time only.",
            ],
            ["Trim", "Drag either edge."],
            [
              "Snap off for a moment",
              "Hold [[Shift]] while dragging or trimming.",
            ],
            [
              "Duplicate",
              "[[⌘/Ctrl]] + [[D]], or [[⌘/Ctrl]]-drag to drag out a copy. A duplicated source clip lands right after the original on its track.",
            ],
            [
              "Split",
              "[[⌘/Ctrl]] + [[E]] splits the selected layer clip at the playhead. Source clips split from their own menu.",
            ],
            [
              "Delete",
              "[[Delete]] or [[Backspace]]: the range selection first, then the selected clip, source clip or track.",
            ],
            [
              "Cut, copy, paste",
              "[[⌘/Ctrl]] + [[X]], [[C]], [[V]]. Cut and copy take the range selection when there is one. Paste lands at the playhead on the selected layer and overwrites what it covers. They work on a selected source clip too: its copy pastes at the playhead into the selected source track. Effects travel with the clips.",
            ],
          ],
        },
        {
          type: "figure",
          shot: "editing-clip-menu",
          alt: "A layer clip's right-click menu: Jump to start, Cut, Copy, Paste, Duplicate, Split at playhead and Delete.",
          caption: "Right-click any clip for **Clip actions**.",
          width: 560,
        },
        { type: "h3", text: "Layers and tracks" },
        {
          type: "list",
          items: [
            "Add a layer with **+ Layer** below the layers, or **Insert layer above/below** from a layer's menu. Add a source track with **+ Track**, or drop media on the **New Source Track** row.",
            "Rename with **Rename…** or by double-clicking the name.",
            "Reorder by dragging the grip, by pressing [[Enter]] on the grip and using the arrow keys, or with **Move up** and **Move down**.",
            "The eye button hides a row's picture. The **fx** button bypasses its effects.",
            "The lock in the Source Tracks header keeps the takes in place while you arrange; see **Lock source tracks** below.",
          ],
        },
        {
          type: "figure",
          shot: "editing-layer-menu",
          alt: "A layer header's right-click menu with Rename, Duplicate, Delete, Disable FX, Add FX, Insert text at playhead, Insert FX clip at playhead, Insert layer above and below, and Move up and down.",
          width: 560,
        },
        { type: "h3", text: "Lock source tracks" },
        {
          type: "p",
          text: "The lock in the Source Tracks header stops edits that would change the source tracks' timing or contents, so you can cut between takes without nudging them. Click it again to unlock. While locked, the source tracks look less saturated, and zvid refuses:",
        },
        {
          type: "list",
          items: [
            "Moving or trimming a source clip, by dragging or with **Start**, **Length** and **Offset** in the Clip panel.",
            "**Cut**, **Duplicate**, **Split at playhead** and **Delete** on a source clip, **Paste** into a source track, and **Add MIDI Clip**. Their menu items are disabled, and the shortcuts show **Source tracks are locked** in the status bar.",
            "Reordering or deleting a source track. Its grip, **Move up**, **Move down** and **Delete** are disabled.",
          ],
        },
        {
          type: "p",
          text: "Everything that leaves the takes where they are still works:",
        },
        {
          type: "list",
          items: [
            "Selecting and copying source clips, **Copy to layer**, and [[⌘/Ctrl]]-clicking a source clip to send it to the arrangement.",
            "Committing windows with [[1]]–[[9]].",
            "Adding, duplicating and renaming source tracks, the eye and **fx** buttons, and editing a source track's or source clip's effects.",
          ],
        },
        {
          type: "p",
          text: "Two things still add to locked tracks. Media dropped on a locked track goes after its last clip instead of where you dropped it, and recorded takes land where they were recorded.",
        },
        {
          type: "p",
          text: "The lock is saved with the session, so it's still on when you reopen it. Imported Live sets start locked, as described in [Opening a Live Set](../ableton/#import).",
        },
      ],
    },
    {
      id: "musical-timeline",
      title: "The musical timeline",
      blocks: [
        {
          type: "figure",
          shot: "editing-toolbar",
          alt: "The timeline toolbar: Tempo and Time scale buttons, Snap, the BPM control and the Time Sig control.",
          width: 720,
        },
        {
          type: "table",
          compact: true,
          head: ["Control", "What it does"],
          rows: [
            [
              "**Tempo / Time**",
              "Switches the ruler between bars and beats, and timecode.",
            ],
            [
              "**Snap**",
              "Snaps moves, trims and selections to the grid. On by default; hold [[Shift]] to bypass it for one drag.",
            ],
            [
              "**BPM**",
              "The session tempo, from 60 to 220. The − and + buttons step by 5. Drag the readout up or down to change it, holding [[Shift]] for finer steps. Hold the pointer still on it, or focus it and press [[Enter]], to type a tempo: [[Enter]] applies it and [[Esc]] cancels. Typed tempos are rounded to whole BPM and kept within 60–220. BPM always counts quarter notes, whatever the time signature: at 120 BPM a quarter note lasts 0.5 s, so in 6/8 each eighth-note beat lasts 0.25 s. Changing the tempo while playing carries on from the current position at the new tempo.",
            ],
            [
              "**Time Sig**",
              "The time signature. The − and + buttons, or [[↑]] and [[↓]] in the field, step from 1/1 to 12/8, including /3, /5 and /7 beats. Or type any signature as N/M, such as 7/5, and press [[Enter]], press [[Tab]] or click elsewhere to apply it; [[Esc]] cancels. Both numbers must be from 1 to 99, and anything else puts back the current signature. From a typed signature between two of those steps, such as 3/6, the buttons go to the nearest step on that side (3/7 with +, 3/5 with −). Past 12/8, such as 13/16, + is off and − goes back to 12/8.",
            ],
            [
              "Grid",
              "Adapts to your zoom, from whole bars down to 1/32 notes. Snapping uses whatever the grid shows.",
            ],
          ],
        },
        {
          type: "p",
          text: "Clips are placed in beats. When you change the tempo, every clip keeps its bar and beat position, so it starts earlier or later in time. Most clips also keep their length in beats, so they get shorter or longer and clips that were back to back stay back to back. MIDI clips keep their **Length**, **MIDI Length** and loop in beats, so all their notes still play and a looped clip still plays its whole loop. Media clips on source tracks are the exception: they keep their length in seconds, so the video or audio inside still plays at its own speed. When you change the time signature, clips stay at the same moment and the bar lines move around them, so a clip can start in a different bar.",
        },
        {
          type: "p",
          text: "In bars and beats, positions read `bar.beat.sixteenth`, counting from 1, so 3.2.1 is the start of the second beat of bar 3. A beat is the note the time signature's lower number names, and a sixteenth is a quarter of that beat, so in 6/8 it is a 32nd note.",
        },
        { type: "h3", text: "Zoom and pan" },
        {
          type: "list",
          items: [
            "Zoom from 25% to 800% with **Zoom out**, **Zoom in** or the slider. Drag the percentage up and down to zoom, or hold the pointer still on it to type a zoom.",
            "Right-drag the ruler up and down to zoom, or sideways to pan. Middle-drag, or hold [[Space]] and drag, to pan anywhere.",
            "A left press on the ruler scrubs the playhead.",
          ],
        },
        { type: "h3", text: "Loops" },
        {
          type: "p",
          text: "Drag in the loop strip along the bottom of the ruler to choose a range, then press [[L]] (or double-click it) to lock it as the loop. Drag the loop's edges or middle to adjust it; double-click elsewhere in the strip to loop that bar; click once to clear. [[⌘/Ctrl]] + [[L]] loops the current range selection, or clears the loop. Right-click the strip for **Create loop in marker**, **Create loop out marker**, **Create loop area** and **Delete loop**.",
        },
        {
          type: "figure",
          shot: "editing-loop",
          alt: "The ruler with a locked loop region spanning about two bars.",
          width: 760,
        },
        { type: "h3", text: "Transport" },
        {
          type: "list",
          items: [
            "The outer buttons jump to the loop's start and end when there is one, otherwise the timeline's ([[⌘/Ctrl]] + [[←]] / [[→]]).",
            "The inner buttons jump back or forward half a bar, landing on the grid when Snap is on.",
            "[[⌘/Ctrl]]-click **Play** to play from the loop start. Playback wraps at the loop's out marker.",
            "The light beside the clock is yellow when stopped, green when playing and red when recording.",
          ],
        },
      ],
    },
    {
      id: "randomize",
      title: "Randomize arrangement",
      blocks: [
        {
          type: "video",
          id: "randomize",
          caption: "Two clicks of the wand, then play from the start.",
        },
        {
          type: "p",
          text: "The wand in the transport (**Randomize arrangement**) throws out the current arrangement and builds a new one from your source tracks. It's a fast way to find a starting cut for performance videos and visualizers. On a session with no arrangement yet, the **Generate a sweet timeline** prompt does the same thing.",
        },
        {
          type: "list",
          items: [
            "It replaces every layer with **Layer 1**, **Layer 2**, **Layer 3** and an **Audio** layer. The old layers take their clips, layer effects, clip effect stacks, FX clips, text clips and fill clips with them, and **Order** effects stop excluding them. Effects on the **Global** stack are kept.",
            "It stops playback, returns the playhead to the start and selects the first new Layer 1 window. The loop region doesn't change, so the playhead can end up outside it.",
            "Windows last from a quarter bar to two bars and always sit inside real source footage. Layers 2 and 3 start their windows on a quarter-bar grid (one beat in 4/4; between beats in meters such as 3/4 or 7/8). Layer 1 and the Audio layer are filled back to back from where each source clip starts, so their windows follow your source clips, can start off the grid and end where a source clip ends.",
            "Layer 1 covers everywhere some video or still image source has picture. Layer 2 starts a window at each step half the time, and Layer 3 a quarter of the time.",
            "Each new window with sound gets a default **Gain** effect, including Layer 1–3 windows cut from video with audio, so those play their sound too. Where layers overlap, several copies of the same clip's sound play at different offsets, on top of the Audio layer. To hear only the Audio layer, set those windows' Gain to **Mute**, or add a **Gain** to each layer (right-click its header › **Add FX**) and mute it there.",
            "The Audio layer is built from your audio-only sources. If one audio clip spans the whole length, it's used uncut. With only audio sources, Layers 1–3 stay empty and only the Audio layer gets windows.",
            "Hidden source tracks are left out of Layers 1–3, since a hidden track draws nothing, and their footage doesn't extend the arrangement. Hide doesn't mute, so a hidden track's audio-only clips still go on the Audio layer. If every source track with picture is hidden, the wand shows `Every source track with footage is hidden. Show one before randomizing the arrangement.` and changes nothing.",
            "MIDI clips are skipped. In a blank or MIDI-only session the wand shows `Open a session or import source media before randomizing the arrangement.` and changes nothing.",
            "It stops at the session length if you've set one, otherwise at the end of the last video or still image source (in an audio-only session, the last source of any kind). Audio-only sources don't extend it otherwise, and the arrangement is always at least one bar long.",
            "The whole rebuild is one undo step, so [[⌘/Ctrl]] + [[Z]] brings back what you had. Click again for another take.",
            "Clicking the wand while recording ends the take first. The take lands on its source track as a separate **Record** undo step after the rebuild, so it isn't part of the new arrangement, and its `Recorded 1 clip.` status replaces the wand's.",
            "A read-only tab can't randomize: the wand opens the **Take over** prompt instead. See [Collaboration](../collaboration/#sessions).",
          ],
        },
      ],
    },
    {
      id: "menus",
      title: "Menus",
      blocks: [
        {
          type: "figure",
          shot: "editing-edit-menu",
          alt: "The Edit menu open with nothing selected: Undo, Redo, Cut, Copy, Paste and the Audio submenu.",
          width: 560,
        },
        {
          type: "table",
          compact: true,
          head: ["Menu", "Items"],
          rows: [
            [
              "**File**",
              "New Session · Open › Session… and Samples › Default, MIDI · Import Media · Locate Offline Media… (reads **All Media Linked** and is disabled when nothing is offline) · [Media Storage…](../collaboration/#media-storage) · Session Settings… · Media Sync Status… (only while media sync is showing) · **Light Theme** / **Dark Theme** · Connect to Share (**Disconnect from Share** while connected) · Save · Export › Video…, Project…",
            ],
            [
              "**Edit**",
              "Undo and Redo, named after the change · Cut, Copy, Paste · **Selection** (while there's a range selection) · **Clip: <name>** (while a layer clip is selected) · **Layer: <name>** (while a layer is selected) · **Audio** › Recompute audio",
            ],
            [
              "**Help**",
              "Getting Started (a short hint in the status bar) · Install Capture Plugin · Download Desktop App (in the desktop app: Check for Updates…) · the build label at the bottom (`zvid`, the build's commit and its build date), which opens that commit on GitHub",
            ],
            [
              "Clip actions",
              "Jump to start · Cut · Copy · Paste · Duplicate · Split at playhead · Delete",
            ],
            ["Source clip actions", "The clip actions, plus Copy to layer"],
            [
              "Source track lane",
              "Actions for the track's selected clip, plus **Add MIDI Clip**",
            ],
            [
              "Selection actions",
              "Cut · Copy · Delete · Insert Track › each track · Insert Fill Clip · Insert Text Clip · Insert FX Clip · Clear selection",
            ],
            [
              "Layer header actions",
              "Rename… · Duplicate · Delete · Disable/Enable FX · Add FX · Insert text at playhead · Insert FX clip at playhead · Insert layer above/below · Move up/down",
            ],
            [
              "Source track actions",
              "Rename… · Duplicate · Delete · Move up · Move down",
            ],
          ],
        },
        {
          type: "p",
          text: "A selected source clip gives Edit's Cut, Copy and Paste but no **Clip** submenu; right-click the clip for its other actions. **New Session** shows its shortcut only in the desktop app, because browsers keep that shortcut for a new window. **Light Theme** / **Dark Theme** switches the whole app between themes; it isn't a session setting and isn't an undo step.",
        },
        {
          type: "p",
          text: "Opening a session or sample from **File › Open** is itself an undo step (**Undo Open session**); see [Undo and history](#undo).",
        },
        {
          type: "p",
          text: "Press the [[Menu]] key or [[Shift]] + [[F10]] to open the menu for whatever's selected, without a mouse.",
        },
      ],
    },
    {
      id: "undo",
      title: "Undo and history",
      blocks: [
        {
          type: "p",
          text: "Every edit is one undo step, named after what it did: **Undo Move clip**, **Undo Split clip**, **Undo Create window**, **Undo Adjust BPM** and so on, as the Edit menu shows. A whole drag counts as one step. Undo and Redo stop playback and cancel a clip drag or trim in progress. A tab keeps every step until you reload it. History is also saved with your session, so it survives a reload, but only the newest 100 steps are saved.",
        },
        {
          type: "p",
          text: "A few changes that aren't edits are steps too. Zooming (**Undo Zoom in**, **Undo Zoom out**) and setting or clearing the loop are in history, though they don't mark the session unsaved. Opening a session or sample is an **Open session** step: undoing it goes back to the session you had before, which may be an empty **Untitled session**, and Redo brings the opened one back.",
        },
      ],
    },
    {
      id: "shortcuts",
      title: "Keyboard shortcuts",
      blocks: [
        {
          type: "p",
          text: "Shortcuts don't fire while you're typing in a field. A focused slider, such as **Timeline zoom** or **Preview volume**, keeps only its own keys (the arrows, [[Home]], [[End]], [[Page Up]] and [[Page Down]]); every other shortcut still works, so you can zoom and then press [[⌘/Ctrl]] + [[Z]] to undo it.",
        },
        {
          type: "keys",
          rows: [
            {
              keys: ["Space"],
              action: "Play or pause (on release). Hold and drag to pan.",
            },
            {
              keys: ["⌘/Ctrl", "Space"],
              action: "Play from the loop's in marker",
            },
            { keys: ["⌘/Ctrl", "Z"], action: "Undo" },
            {
              keys: ["⌘/Ctrl", "Shift", "Z"],
              action: "Redo (also ⌘/Ctrl + Y)",
            },
            { keys: ["⌘/Ctrl", "X / C / V"], action: "Cut, copy, paste" },
            {
              keys: ["⌘/Ctrl", "D"],
              action: "Duplicate (a source clip's copy goes right after it)",
            },
            {
              keys: ["⌘/Ctrl", "E"],
              action:
                "Split a layer clip at the playhead (source clips split from their menu)",
            },
            { keys: ["Delete"], action: "Delete (or Backspace)" },
            { keys: ["Esc"], action: "Clear the selection" },
            { keys: ["1–9"], action: "Commit the range to source track N" },
            { keys: ["←", "→"], action: "Step one frame (Shift: five)" },
            {
              keys: ["⌘/Ctrl", "← / →"],
              action: "Jump to loop markers, then timeline ends",
            },
            {
              keys: ["Home", "End"],
              action: "Start or last frame of the content",
            },
            { keys: ["↑", "↓"], action: "Select the layer above or below" },
            { keys: ["L"], action: "Lock the playback range as the loop" },
            { keys: ["⌘/Ctrl", "L"], action: "Set or clear the loop" },
            { keys: ["⌘/Ctrl", "S"], action: "Save to Sessions" },
            { keys: ["Shift", "F10"], action: "Open the context menu" },
          ],
        },
      ],
    },
  ],
};
