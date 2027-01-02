import { compactTable, type Guide } from "./types";

export const video: Guide = {
  id: "video",
  title: "Video and compositing",
  accent: "cyan",
  summary:
    "A GPU compositor with effect stacks on every clip, layer and the whole frame. FX clips act like adjustment layers, layers can mask each other, and you transform, title and grade right in the preview.",
  sections: [
    {
      id: "compositing",
      title: "How the picture is built",
      blocks: [
        {
          type: "list",
          items: [
            "**Layer 1 draws on top.** Each lower layer draws beneath it, with normal transparency.",
            "**Order** (on the Global stack of every session) arranges layers into bands, columns or a grid. Turn it off and every layer covers the whole frame, so they overlap.",
            "**Layout** sits on every layer and anchors the picture within its slot: Center, Top or Bottom. Add a Layout to a clip to override its layer's for that clip.",
          ],
        },
        {
          type: "p",
          text: "Order's **Layers** menu picks which layers it arranges. An unchecked layer gets no slot. It draws over the full frame in its normal stacking order, so arranged layers above it can hide it. **Include all** and **Exclude all** at the bottom of the menu check or uncheck every layer.",
        },
        {
          type: "list",
          items: [
            '**Grid** has room for Grid Size × Grid Size layers, so 3×3 holds nine. Layers past the last cell aren\'t drawn, and the Order device shows "2 layers hidden by grid". Raise **Grid Size** or uncheck layers in **Layers** to bring them back.',
            "A hidden layer (its eye toggled off) takes no slot. The other layers move up to close the gap.",
            "**Spacing** and **Margin** are pixels at 1080p and scale with the canvas's shorter side, like other pixel sizes. Large values on a big Grid can leave the cells almost no room, so you see mostly the **Border** color.",
            "Deleting a layer you've unchecked removes it from the **Layers** list. Undo brings it back still unchecked.",
          ],
        },
        { type: "h3", text: "Effect stacks" },
        compactTable(
          ["Stack", "Applies to"],
          [
            ["Clip", "That clip, first."],
            ["Layer", "Each of the layer's clips."],
            ["Global", "The finished frame."],
            [
              "FX clip",
              "Everything beneath it, for the clip's time and inside its box.",
            ],
          ],
        ),
        {
          type: "p",
          text: "A layer clip also inherits its source track's and source clip's effects, ahead of its own. The FX panel shows the stacks left to right as **Global**, the layer, then **Clip**. Turning a layer's FX off (its **fx** button, or **Disable FX** in its menu) bypasses its effects; content devices like Layout, Color and Text still apply.",
        },
        { type: "h3", text: "FX clips" },
        {
          type: "p",
          text: 'An FX clip is an adjustment clip with no picture of its own. Its effects apply to the layers beneath it while it plays, and its label lists them, like "FX · Colorize, Pixelate". Drag a range on a layer and choose **Insert FX Clip**, or use **Insert FX clip at playhead** from the layer menu.',
        },
        {
          type: "list",
          items: [
            "Add an **Order** to an FX clip to rearrange the layers beneath it for just that stretch. Its **Layers** menu lists only those layers; layers above the FX clip are never arranged.",
            "An FX clip's Order always arranges first, before the clip's other effects. When it isn't the first device, it shows \"Arranges the layers before the effects to its left\".",
            "Add a **Mask** to limit where its effects apply, **Opacity** to mix them, or **Transform** and **Move** to move the box it adjusts.",
            "With an Order, the FX clip's **Opacity** and **Mask** mix its other effects over the arranged picture. They don't fade the arrangement itself in or out.",
            "Turning off the **fx** button of the FX clip's layer bypasses all of the clip's effects, its Order included. Hiding that layer does the same.",
            "Add a **Transition** to blend between what's beneath it at its start and at its end. See [Transitions](#transitions).",
          ],
        },
        { type: "h3", text: "Masks" },
        {
          type: "p",
          text: "Add a **Mask** to a layer and pick a **Target** layer. In **Additive** mode the layer only shows where the target draws; in **Subtractive** mode the target's shape is cut out of it. The target still draws normally, unless it's hidden, in which case it's used only as the mask.",
        },
        {
          type: "list",
          items: [
            "A Mask on a clip replaces its layer's Mask for that clip. A clip Mask with **Target** **None** unmasks that clip, even when its layer has a Mask.",
            "Where the target has no clip playing, **Additive** hides the layer and **Subtractive** leaves it whole.",
            "FX clips on the target layer don't count as drawing. Where the target is playing an FX clip, **Additive** hides the masked layer.",
            "A layer can't mask itself.",
            "Deleting the target layer sets **Target** back to **None**.",
            "Turning off the masked layer's **fx** button bypasses its Mask too.",
          ],
        },
        {
          type: "p",
          text: "The mask is the target as drawn, after its effects, **Transform** and **Opacity**. A target at Opacity 0.5 masks at half strength. Turning off the target layer's **fx** button drops its Transform, so the mask covers the target's whole slot.",
        },
        {
          type: "p",
          text: "A mask uses the target's pixels where they land on the canvas. A new session's global **Order** (Vertical) gives each layer its own slot, so masking a layer by a layer in another slot hides it entirely in **Additive** mode. When masking, uncheck both layers in the Order's **Layers** menu, or remove the Order.",
        },
      ],
    },
    {
      id: "adding-effects",
      title: "Adding effects",
      blocks: [
        {
          type: "p",
          text: "Click **+** at the end of a stack, or right-click a layer header › **Add FX**. The Add menu groups video effects into Transform, Color, Blur, Distort, Glitch, Stylize and Text, each with a one-line description. Devices work the same way as audio ones: bypass, collapse, drag to reorder or to another stack, and double-click a knob to reset it. See [Working with devices](../audio/#devices).",
        },
        {
          type: "figure",
          shot: "video-add-menu",
          alt: "The Add menu on a layer with the Video group's Color category open, listing Colorize, Exposure, Contrast, Levels, Scopes, LUT, Opacity and Color.",
          width: 760,
        },
      ],
    },
    {
      id: "effects",
      title: "Video effects",
      blocks: [
        {
          type: "p",
          text: "Every video effect, with its controls and defaults. Pixel sizes are at 1080p and scale with your canvas.",
        },
        { type: "h3", text: "Transform" },
        {
          type: "table",
          head: ["Effect", "Controls (default)"],
          rows: [
            [
              "**Transform**: moves, resizes and rotates.",
              "X, Y ±200% (0) · Width, Height 5–800% (100%) · Origin X, Y ±100% (0) · Rotation ±180° (0°)",
            ],
            [
              "**Move**: travels from a start to an end placement over each clip, optionally through up to four waypoints. Edit its path on the preview; see [Move paths](#move-path).",
              "Motion Linear, Ease In, Ease Out, Ease In Out (Ease In Out) · Start, Points 1–4 and End, each with Transform's controls · Path Lines or Curve (Curve)",
            ],
            [
              "**Zoom & Pan**: a Ken Burns move.",
              "Start Zoom 1–4× (1×) · Start X, Y (50%) · End Zoom (1.2×) · End X, Y (50%)",
            ],
            [
              "**Shape**: draws the layer inside a shape, or along its outline.",
              "Shape Rectangle, Oval, Star, Arrow or Custom (from SVG media) · Stroke 0–200 px (0 = filled) · Dash, Gap, Offset · Drawn 0–100% (100%)",
            ],
            [
              "**Order**: arranges layers in rows, columns or a grid. Global and FX clips.",
              "Order Vertical, Horizontal, Grid · Layers checklist · Grid Size 2×2–6×6 · Spacing, Margin 0–200 px · Border color",
            ],
            [
              "**Layout**: anchors the picture in its slot. One per layer, and a clip can have its own.",
              "Position Center, Top, Bottom (Center)",
            ],
            ["**Mask**", "Target layer · Mode Additive or Subtractive"],
            [
              "**Retime**: speed, freeze or reverse a clip's video, GIF or Lottie. Clips only.",
              "Speed −5× to 5× (1×), where 0 freezes and negative plays backwards · Interpolation None or Blend",
            ],
            [
              "**Transition**: FX clips only.",
              "See [Transitions](#transitions)",
            ],
          ],
        },
        { type: "h3", text: "Retime" },
        {
          type: "list",
          items: [
            "Only the picture is retimed. The clip's sound keeps its own timing.",
            "Playback starts from the clip's first frame and loops through the media when it runs past either end. At −1×, an untrimmed clip has nothing before its first frame, so it plays backwards from the end of the file.",
            "Splitting a retimed clip or trimming its start doesn't change the frames that remain. Both halves of a frozen clip stay on the same frame.",
          ],
        },
        { type: "h3", text: "Color" },
        {
          type: "table",
          head: ["Effect", "Controls (default)"],
          rows: [
            [
              "**Levels**: grade with color wheels and curves.",
              "Lift, Gamma, Offset −1–1 (0) and Gain 0–4 (1) wheels, each with Y, R, G, B values · Master, R, G, B curves over a live histogram",
            ],
            [
              "**LUT**: grade through a 3D lookup table.",
              "LUT: None, a built-in look, or an imported `.cube` · Intensity 0–100% (100%)",
            ],
            ["**Exposure**", "Exposure −4 to +4 EV (0)"],
            ["**Contrast**", "Contrast 0–2 (1) · Pivot 0–1 (0.435)"],
            ["**Colorize**: shifts the hue.", "Hue Shift ±360° (0°)"],
            ["**Opacity**", "Opacity (100%)"],
            [
              "**Color**: paints fill clips.",
              "Type Solid or Gradient · Color or Gradient · Opacity",
            ],
            [
              "**Scopes**: view only.",
              "Shows an RGB waveform of the picture at that point in the stack",
            ],
          ],
        },
        {
          type: "figure",
          shot: "video-levels",
          alt: "The Levels device: Lift, Gamma, Gain and Offset color wheels beside a tone curve over a histogram.",
          caption:
            "**Levels**: drag a wheel's puck to tint and its ring to adjust the master; double-click to reset. Click the curve to add points, and double-click or press [[Delete]] to remove one.",
        },
        {
          type: "p",
          text: "The **LUT** picker offers **Built-in** looks (Black & White Film, Sepia, Faded Vintage Print, Warm 70s Film, Cool 90s Film, Bleach Bypass, Cross-Processed, Two-Strip Color, High-Contrast Film and Teal & Orange) and any `.cube` files you've imported as media. LUTs must be 3D, sized 2 to 256.",
        },
        {
          type: "figure",
          shot: "video-lut",
          alt: "The LUT device with its picker open, listing None, the built-in looks and imported media.",
          width: 640,
        },
        { type: "h3", text: "Blur, Distort and Glitch" },
        {
          type: "table",
          head: ["Effect", "Controls (default)"],
          rows: [
            ["**Gaussian Blur**", "Radius 0–100 px (20)"],
            [
              "**Motion Blur**: a directional smear.",
              "Angle 0–180° (0°, horizontal) · Distance 0–400 px (60)",
            ],
            ["**Pixelate**", "Pixel Size (50%)"],
            [
              "**Distortion**: waves, ripples, twirls and bulges.",
              "Type Wave, Ripple, Twirl, Bulge, Fisheye, Turbulence · Edges Clamp, Mirror, Transparent · Amount ±100% (30%) · Size · Speed · Angle (Wave) · Center X, Y",
            ],
            [
              "**Refraction**: the picture through water or glass.",
              "Type Water, Frosted Glass, Reeded Glass, Glass Blocks · Amount · Scale · Speed (Water) · Angle (Reeded) · Dispersion",
            ],
            [
              "**Analog Glitch**: tape jitter and color bleed.",
              "Low (0%) · High (50%)",
            ],
            [
              "**Digital Glitch**: blocky corruption.",
              "Amount · Block Size · Displace · Channel Shift · Color Crush · Rate 1–30/s (8)",
            ],
          ],
        },
        { type: "h3", text: "Stylize" },
        {
          type: "table",
          head: ["Effect", "Controls (default)"],
          rows: [
            [
              "**Bloom**: bright areas glow.",
              "Threshold (70%) · Intensity 0–200% (60%) · Radius (40%) · Tint",
            ],
            [
              "**Caustics**: animated underwater light.",
              "Intensity · Scale · Speed · Warp · Color · Blend Add, Screen or Multiply (Screen)",
            ],
            [
              "**Negative Split**: inverts a brightness range.",
              "Low (0%) · High (100%)",
            ],
          ],
        },
      ],
    },
    {
      id: "text",
      title: "Text and titles",
      blocks: [
        {
          type: "p",
          text: "A text clip's **Text** device holds the words and every style control. Double-click the text in the preview (or select it and press [[Enter]]) to type right on the canvas. [[Enter]] adds a line, [[Esc]] or [[⌘/Ctrl]] + [[Enter]] finishes, [[⌘/Ctrl]] + [[B]], [[I]], [[U]] toggle bold, italic and underline, and [[⌘/Ctrl]] + [[Shift]] + [[>]] or [[<]] changes the size.",
        },
        {
          type: "p",
          text: "A Text device only draws on a text clip, so the Add menu offers **Text** nowhere else, and **Paste** and **Duplicate** won't add a second one. A Text left on another kind of clip, such as from an older session, shows **Not supported here**. If a text clip has more than one enabled Text, it draws the **last** one, which also names its timeline card, and the others say **Not drawn**. Bypass the last Text to fall back to the one before it.",
        },
        {
          type: "figure",
          shot: "video-text-edit",
          alt: "Typing Hello, zvid directly on the preview canvas.",
          width: 520,
        },
        compactTable(
          ["Control", "Options (default)"],
          [
            [
              "Font and Weight",
              "Any weight the font has, Thin to Black (Regular)",
            ],
            ["Style", "Bold, Italic, Underline, Strikethrough, All caps"],
            [
              "Align · Vertical",
              "Left, Center, Right, Justify (Center) · Top, Middle, Bottom (Middle)",
            ],
            ["Resize to fit", "Shrinks the text to fit its box (Off)"],
            ["Path", "None or Circle, with a Radius"],
            ["Fill", "Solid color (white) or a Gradient"],
            ["Stroke", "Color, width 0–20 px, and Dash, Gap, Offset"],
            ["Shadow", "Color, Blur, X and Y (Off)"],
            [
              "Size · Leading · Tracking · Padding",
              "8–600 px (96) · 0.6–3× (1.2×) · −0.2–1 em (0) · 0–200 px",
            ],
          ],
        ),
        {
          type: "p",
          text: "The font picker searches three groups: **Bundled** fonts (Inter, Montserrat, Playfair Display, Bebas Neue, Anton, Space Grotesk, IBM Plex Mono), popular **Google Fonts** (and any other family by name), and **Local** fonts on your computer. Local fonts may look different for collaborators who don't have them. Type a name that isn't listed to get **Use Google Font “…”**.",
        },
        {
          type: "list",
          items: [
            "A font that can't be loaded, such as a misspelled Google family, a Local font missing on this machine, or any Google font with no network, shows **Font not available: <name>** on the Text device and draws in Inter.",
            "**Weight** lists only the weights a bundled font has. If the stored weight isn't one of them, the nearest weight is shown and drawn, and the stored weight comes back when you pick a font that has it.",
          ],
        },
      ],
    },
    {
      id: "transitions",
      title: "Transitions",
      blocks: [
        {
          type: "p",
          text: "A **Transition** lives on an FX clip and blends from what's beneath the clip at its start to what's beneath it at its end. Put an FX clip across the cut between two clips and add a Transition to it. Its timing comes from its Animation section: **Full** (the default) spans the whole FX clip, while Slow, Normal and Fast take 30, 20 and 10 frames, centered. Those are frames at the session's frame rate, so the time changes with it: Fast is a third of a second at 30 fps and a sixth at 60 fps.",
        },
        {
          type: "p",
          text: "**Motion In** eases the first half of the blend, comp A going out, and **Motion Out** eases the second half, comp B coming in. **None** jumps straight to the end of its half.",
        },
        {
          type: "figure",
          shot: "video-transition",
          alt: "The Transition device on an FX clip with its type menu and options, and its Animation section beside it.",
        },
        compactTable(
          ["Type", "Options"],
          [
            [
              "Fade, Dissolve, Dissolve (Noise), Zoom, Page Curl, Twirl, Ripple, Zoom Blur, Spin, Morph, Pixelate, Glitch, Dip to White",
              "None",
            ],
            [
              "Swipe, Push, Reveal, Cover, Flip, Cube",
              "Direction: Left, Right, Up, Down",
            ],
            ["Wipe", "Direction, Softness"],
            [
              "Iris, Iris (Box), Diamond, Star, Heart",
              "Iris: Out or In · Softness",
            ],
            ["Blinds", "Orientation · Count 2–32 · Softness"],
            ["Barn Door", "Orientation · Softness"],
            ["Split", "Orientation"],
            ["Checkerboard", "Count"],
            ["Clock Wipe, Burn", "Softness"],
            ["Radial Wipe", "Origin: Center or a corner · Softness"],
          ],
        ),
        { type: "h3", text: "What gets blended" },
        {
          type: "list",
          items: [
            "The start of the blend (comp A) is everything beneath the FX clip at its first frame, and the end (comp B) is everything beneath it at its last frame.",
            "Comp A holds on its last frame after its clips end, and comp B holds on its first frame before its clips start. Moving video freezes for that part of the Transition. To keep it moving, extend the clips so they overlap the whole FX clip.",
            "A clip that starts and ends inside the FX clip is in neither comp, so it doesn't show at all. For example, a short clip between two others, all under one Transition, is skipped. Put it on a layer above the FX clip, or split the Transition into two.",
            "Only the topmost FX clip with a Transition (or an Order) governs the layers beneath it. Stacking two Transition FX clips over the same span on different layers isn't supported yet and can leave the picture partly transparent. Use one Transition per cut.",
            "Other effects on the same FX clip apply to the blended picture. For example, an Exposure of −1 on the Transition's FX clip darkens the whole blend.",
            "Layers above the FX clip aren't part of either comp, and draw over the Transition as usual.",
            "Turning off the **fx** button of the FX clip's layer bypasses the Transition and gives a plain cut. Hiding that layer should do the same, but for now the cut moves to the FX clip's start or end instead. Use the **fx** button until that's fixed.",
          ],
        },
        { type: "h3", text: "Transitions and the Order animation" },
        {
          type: "p",
          text: "The global **Order** starts with its Animation on, using **Squish** (its entrance style, labeled **Transition**; the other style is **Push**). It animates each clip in as it starts and out as it ends, so a plain cut between two clips on the same layer collapses the outgoing clip and grows the incoming one, with black frames between. Inside a Transition it empties the held comps, so the blend dips to black instead of mixing the two clips. Until that's fixed, turn off the global Order's **Animation** toggle for clean cuts and Transitions.",
        },
      ],
    },
    {
      id: "media",
      title: "Fills, images and animation",
      blocks: [
        {
          type: "list",
          items: [
            "**Fill clips** draw a rectangle over the layer's slot, painted by their Color device.",
            "**Lottie** `.json` and **dotLottie** `.lottie` files import as media and play as vector animations. The MIDI sample's Sky and Train tracks are Lottie.",
            "Animated **GIF**, **WebP**, **PNG** and **AVIF** images play as animations.",
            "Every image, including animated GIF, WebP, PNG and AVIF, Lottie and dotLottie, makes a source clip one 4/4 bar long at the session tempo, whatever the file's own length. An animation loops to fill its clip, so at 120 BPM a 3 s Lottie is cut off at 2 s and starts again, and a 0.3 s GIF repeats. In and Out points don't apply to images.",
            "Animation frames shorter than 20 ms, including GIF frames with no delay, play at 100 ms, as browsers play them. A GIF's loop count is ignored, so a GIF made to play once loops too.",
            "A dotLottie plays the first animation its manifest lists. A `.json` file that isn't a Lottie imports as offline media marked **Not a Lottie animation**.",
            "For now, an image or Lottie animation larger than the browser's maximum texture size (often 8,192 or 16,384 pixels) shows black.",
            "**SVG** files can be used as a custom Shape.",
            "**Retime** speeds up, slows, freezes or reverses any of these, as well as video.",
          ],
        },
      ],
    },
    {
      id: "preview",
      title: "The preview monitor",
      blocks: [
        {
          type: "p",
          text: "The preview has two tabs: **Timeline** shows the program, headed **Program** and the clip under the playhead, and **Media** plays the video or audio you've picked in the Media drawer. Only video and audio open there: double-clicking an image, animated GIF, Lottie or LUT in the drawer, or pressing Enter on one, does nothing. Drag the splitter between the timeline and the preview to resize it; double-click to reset.",
        },
        { type: "h3", text: "Transform on the canvas" },
        { type: "video", id: "transform" },
        compactTable(
          ["To", "Do this"],
          [
            [
              "Select",
              "Click the topmost layer under the pointer. [[Esc]] deselects.",
            ],
            [
              "Move",
              "Drag it, grabbing the layer away from the origin marker: pressing the marker, which starts at the center, moves the pivot instead. Hold [[Shift]] to lock to one axis. Moves don't snap. Arrow keys nudge 1 px, [[Shift]] + arrows 10 px, in canvas pixels even inside a rotated layer. Each press is its own undo step.",
            ],
            [
              "Resize",
              "Drag one of the eight handles. [[Shift]] keeps the aspect ratio, [[⌘/Ctrl]] resizes from the center. Edges snap to the canvas edges and center lines unless the layer's parent is rotated. Width and height stop at 5%, and dragging past the opposite edge doesn't flip the layer.",
            ],
            [
              "Rotate",
              "Drag the handle above the box, or just outside a corner. [[Shift]] snaps to 15°. Double-click the handle to straighten.",
            ],
            [
              "Move the pivot",
              "Drag the origin marker. It snaps to the box's edges, corners and center. Double-click it to center.",
            ],
          ],
        ),
        {
          type: "p",
          text: "Edits go to the selected clip's own Transform (added on your first edit), or to the layer's Transform when only a layer is selected. Dragging turns a bypassed Transform back on. With the layer's FX off, a drag on a selected layer edits a Transform the preview doesn't draw, so nothing appears to move. Pressing [[Esc]] mid-drag doesn't cancel it: it deselects and keeps the part of the move made so far as an undo step.",
        },
        {
          type: "figure",
          shot: "video-transform",
          alt: "The preview with a layer selected, showing its eight resize handles, rotation handle and origin marker.",
          width: 480,
        },
        { type: "h3", text: "Scopes" },
        {
          type: "p",
          text: "Click **Scopes** in the preview header to open a resizable panel under the monitor with **Waveform**, **Parade**, **Vectorscope** (with 75% color targets and a skin-tone line) and **Histogram**. They read the composited program frame, so a solid color shows as a single small point on the Vectorscope. Scopes follow the Media tab too.",
        },
        {
          type: "figure",
          shot: "video-scopes",
          alt: "The Scopes panel under the preview showing a vectorscope during playback.",
          width: 480,
        },
      ],
    },
    {
      id: "move-path",
      title: "Move paths",
      blocks: [
        {
          type: "p",
          text: "When a clip with a **Move** is selected, the preview draws its motion path: **Start**, the numbered waypoints and **End** as dots joined by the path.",
        },
        compactTable(
          ["To", "Do this"],
          [
            [
              "Move a point",
              "Drag its dot. Hold [[Shift]] to lock to one axis.",
            ],
            [
              "Add a waypoint",
              "Click the path where you want it. A Move has at most four waypoints; clicking the path at the limit shows a hint instead.",
            ],
            ["Remove a waypoint", "Right-click or [[Alt]]-click its dot."],
          ],
        ),
        {
          type: "p",
          text: "On the Move device, the **Start**, **1**–**4** and **End** chips pick which point the knobs edit, and they stay in sync with the dot you last touched on the preview. A dimmed chip adds the next waypoint, and **Remove** deletes the selected one.",
        },
        {
          type: "list",
          items: [
            "X and Y run from −200% to +200%, so a point can sit off the canvas, for a layer that flies in from off-screen. Edit off-canvas points with the knobs for now.",
            "The path is drawn from the Move as stored. A Reactive or LFO in its Animation section can make playback stray from the drawn path.",
            "A Move runs over **each** clip, so splitting a clip gives each half the whole Move.",
          ],
        },
      ],
    },
    {
      id: "canvas",
      title: "Canvas and frame rate",
      blocks: [
        {
          type: "p",
          text: "Open **File › Session Settings…** ([[⌘/Ctrl]] + [[,]], or click the resolution in the status bar) to set the canvas and timing. zvid also picks them up from the first video you import.",
        },
        {
          type: "list",
          items: [
            "**Canvas**: 1080p 16:9 (1920 × 1080), 1080 × 1920 9:16, 1080 × 1080 1:1, 4K 16:9, 720p 16:9, or a custom size. Custom width and height must be even whole numbers from 16 to 7680 px, since video encoders need even sizes. With the aspect lock on, the other side follows and is rounded to an even size. The swap button flips width and height.",
            "**Frame rate**: 23.976, 24, 25, 29.97, 30, 50, 59.94 or 60 fps, or a custom rate from 1 to 240 fps. Apply stays disabled while a custom rate is outside that range.",
            "**Session length**: set where the timeline, preview and export end, or leave it to end with the last clip.",
            "**Video encoding** and **Audio**: the session's video codec, quality or bitrate, and audio bitrate and sample rate. The Export dialog starts from these; see the [Export settings](../export/#output).",
          ],
        },
        {
          type: "p",
          text: "Changing the frame rate leaves clips at their musical (beat) positions. A set session length keeps its time and is recounted in frames at the new rate, and [motion](../motion/#clip-mode) timings, which are counted in frames, play faster or slower in seconds. Everything you change in the dialog is one undo step.",
        },
        {
          type: "p",
          text: "Sessions store positions in whole frames at the session rate. At rates where beats fall between frames, such as the NTSC rates (23.976, 29.97, 59.94) or 128 BPM at 30 fps, each clip's start and end are rounded to the nearest frame, so back-to-back clips stay back to back. zvid also saves the exact beat positions of those clips, so they reopen right on their beats. If another app changes the frames in the file, the clips follow the frames instead.",
        },
        {
          type: "figure",
          shot: "video-session-settings",
          alt: "The Session Settings dialog with Canvas, Timing, Video encoding and Audio sections.",
          width: 560,
        },
      ],
    },
  ],
};
