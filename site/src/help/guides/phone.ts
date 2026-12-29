import { compactTable, type Guide } from "./types";

export const phone: Guide = {
  id: "phone",
  title: "Editing on a phone",
  accent: "silver",
  summary:
    "On a phone, zvid has its own layout, with the preview on top, the timeline below it and tools in reach of your thumb. Swipe to scrub, tap to select, and hold to pick things up.",
  sections: [
    {
      id: "layout",
      title: "The phone layout",
      blocks: [
        {
          type: "p",
          text: "Open zvid in your phone's browser and the phone layout appears on its own. It's used on touch devices whose shorter side is 600 pixels or less, as the browser measures them. Tablets, and small windows on a computer, keep the desktop layout the other guides describe.",
        },
        {
          type: "figure",
          shot: "phone-portrait",
          alt: "zvid on a phone held upright: the top bar, the preview, the transport with its level meter, the timeline with the playhead at its center, and the Media, Edit, FX and Audio tabs along the bottom.",
          caption:
            "Top to bottom: the top bar, the preview, the transport, the timeline and the tabs.",
          width: 320,
        },
        compactTable(
          ["Top bar", "What it does"],
          [
            ["Back arrow", "Opens your **Sessions**."],
            [
              "Curved arrows",
              "**Undo** and **Redo**. Where the bar is too narrow for both, use **⋯ › Edit**.",
            ],
            [
              "**Export**",
              "Renders the video; see [Exporting](#export) below.",
            ],
            [
              "**Share**",
              "Starts a share. On a narrow bar it's a globe. While one is live, it opens the connection status, the invite link and the button to stop or leave.",
            ],
            ["**⋯**", "Opens the [More menu](#more)."],
          ],
        ),
        compactTable(
          ["Tab", "What it does"],
          [
            [
              "**Media**",
              "Opens your sessions, media and recording inputs full screen. **Camera roll** imports from your phone. Close it with **✕**.",
            ],
            ["**Edit**", "Closes the FX sheet and goes back to the timeline."],
            [
              "**FX**",
              "Opens or closes the [FX sheet](#fx) for the selected clip or layer.",
            ],
            ["**Audio**", "Expands or collapses the Audio row."],
          ],
        ),
        {
          type: "p",
          text: "Turn the phone sideways and the preview and transport sit beside the timeline instead of above it. Everything else works the same way.",
        },
        {
          type: "figure",
          shot: "phone-landscape",
          alt: "zvid on a phone held sideways: the top bar, the whole preview, the transport and the tabs on the left, and the timeline on the right.",
          width: 640,
        },
      ],
    },
    {
      id: "timeline",
      title: "Moving through time",
      blocks: [
        {
          type: "p",
          text: "The playhead stays at the center and the timeline moves under it. Only near the start, where there's nothing further left to show, does the playhead move toward the left edge.",
        },
        compactTable(
          ["To", "Do this"],
          [
            [
              "Scrub",
              "Swipe the timeline or the ruler sideways. A quick flick keeps going after you let go. Swiping while it plays pauses playback.",
            ],
            ["Jump to a time", "Tap the ruler."],
            ["Zoom", "Pinch with two fingers. It zooms around the playhead."],
            ["See more layers", "Swipe up or down."],
          ],
        ),
        { type: "h3", text: "Transport" },
        {
          type: "list",
          items: [
            "The buttons on the left jump back to the start, play or pause, and record. With no source track armed, **Record** opens the Record tab instead.",
            "Tap the position to swap between bars and timecode. The ruler changes with it.",
            "**Loop** loops the selected range and clears it, so the range's toolbar goes away. With no range, it loops the selected clip. With nothing selected, it loops one bar from the playhead snapped to the grid, so the loop can start just before or after the playhead.",
            "While a loop is on, **Loop** always turns it off, even if you've selected a new range. Tap it again to loop the new range.",
          ],
        },
      ],
    },
    {
      id: "clips",
      title: "Editing clips",
      blocks: [
        {
          type: "p",
          text: "Tap a clip on a layer to select it. Its trim handles appear, along with a toolbar above the tabs: **Split**, **Duplicate**, **FX**, **Delete** and **More**. Split cuts at the playhead. Tap empty space on a layer to clear the selection.",
        },
        {
          type: "figure",
          shot: "phone-clip",
          alt: "A selected clip on the phone timeline with a handle at each end, and the Split, Duplicate, FX, Delete and More buttons above the tabs.",
          width: 320,
        },
        compactTable(
          ["To", "Do this"],
          [
            ["Trim", "Select the clip, then drag the handle at either end."],
            [
              "Move in time",
              "Hold the clip until it lifts, then drag it sideways.",
            ],
            [
              "Move to another layer",
              "Hold the clip until it lifts, then drag it up or down onto the other layer.",
            ],
            [
              "Open the clip's menu",
              "Hold the clip, then let go without moving. **More** in the toolbar opens the same menu.",
            ],
            [
              "Reorder layers",
              "Hold a layer's name until it lifts, then drag it up or down.",
            ],
            [
              "Widen the labels",
              "Drag the line between the layer names and the timeline sideways. Double-tap it to go back to the default width.",
            ],
            [
              "Make a row taller or shorter",
              "Drag the bottom edge of its name up or down.",
            ],
          ],
        ),
        {
          type: "note",
          text: "Clips on source tracks work the same way: tap one for its toolbar, hold and drag to move it, or hold and let go for its menu, which also has **Copy to layer**. While the source tracks are locked, their clips can't be moved, split, duplicated or deleted.",
        },
      ],
    },
    {
      id: "ranges",
      title: "Filling empty space",
      blocks: [
        {
          type: "p",
          text: "To add something new, first select a range on a layer:",
        },
        {
          type: "list",
          items: [
            "**Double-tap** empty space to select grid cells from the grid line before your finger: enough of them to be about a finger's width or more, so both edges are easy to grab. At the usual zoom that's 2½ beats.",
            "**Hold, then drag** across empty space to select a longer range.",
            "Drag either edge of the range to resize it, or hold it and drag to move it.",
          ],
        },
        {
          type: "figure",
          shot: "phone-range",
          alt: "A striped range selected on an empty layer, with the Fill, Text, FX, Delete and More buttons above the tabs.",
          width: 320,
        },
        {
          type: "p",
          text: "The toolbar changes to match. **Fill**, **Text** and **FX** add that kind of clip over the range, and **Delete** removes whatever the range covers on that layer. **More**, or a tap on the range, opens the full menu, where **Insert Track** shows a source track there. See [Kinds of clips](../editing/#clips) for what each one does.",
        },
      ],
    },
    {
      id: "fx",
      title: "The FX sheet",
      blocks: [
        {
          type: "p",
          text: "Tap **FX** in the clip toolbar or the tabs. The sheet opens at half height, so you can watch the preview while you change an effect.",
        },
        {
          type: "figure",
          shot: "phone-fx",
          alt: "The FX sheet at half height under the preview, with Devices and Animation at the top and the Global, Layer and Clip effects below.",
          width: 320,
        },
        {
          type: "list",
          items: [
            "Drag the sheet's header up for full height, and down to go back to half. Drag down from half height to close it.",
            "You can also tap the bar at the top or the arrows button to switch heights, and **✕** to close.",
            "**Devices** lists the effects and their settings. Tap **+** to add one.",
            "**Animation** holds the Animation and Modulation settings of devices that have them turned on. See [Animation and modulation](../motion/).",
          ],
        },
      ],
    },
    {
      id: "preview",
      title: "Editing in the preview",
      blocks: [
        {
          type: "p",
          text: "With the phone upright, tap the preview once before you move or resize a layer in it. Its border lights up to show it's ready. This keeps a stray swipe from moving your picture. Tap anywhere else to lock it again.",
        },
        {
          type: "p",
          text: "With the phone sideways, the preview is always ready, so you can drag right away.",
        },
      ],
    },
    {
      id: "more",
      title: "The More menu",
      blocks: [
        {
          type: "p",
          text: "Tap **⋯** at the top right for what the desktop app keeps in its menus:",
        },
        compactTable(
          ["Item", "What it does"],
          [
            [
              "**File**",
              "New and saved sessions, samples, importing, Session Settings, the theme, joining a share, and exporting.",
            ],
            [
              "**Edit**",
              "Undo, redo, cut, copy and paste, plus actions for what's selected.",
            ],
            ["**Save to Library**", "Adds the session to your Sessions list."],
            [
              "**Reorder Layers**",
              "Shows a grip on every layer, which you can drag right away. Choose **Done Reordering** when you finish.",
            ],
            [
              "**Hide Source Tracks**",
              "Leaves more room for layers. **Show Source Tracks** brings them back.",
            ],
          ],
        ),
      ],
    },
    {
      id: "export",
      title: "Exporting",
      blocks: [
        {
          type: "p",
          text: "Tap **Export** to choose a range and settings, as in the [Export guide](../export/). Exporting on a phone needs a browser that can encode HEVC or AV1 video at your session's size. If yours can't, **Export** points you to the desktop app for macOS and Windows instead.",
        },
        {
          type: "p",
          text: "To finish on a computer, choose **⋯ › File › Export › Project…** and open the `.zvd` file there. See [Project files](../collaboration/#files).",
        },
      ],
    },
  ],
};
