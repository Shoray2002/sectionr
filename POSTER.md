# Posters and remote control

Sectionr composes finished posters in the plotted.shop design language and can
be driven by an AI agent over MCP. Both work from one **design** document.

## The design document

```json
{
  "modelPath": "/path/to/model.glb",
  "quaternion": [0, 0, 0, 1],
  "views": [{ "view": "left", "label": "Side" }, { "view": "top", "label": "Top" }],
  "params": { "projectionStyle": "plotter", "strokeWidth": 0.3, "hiddenGroups": [] },
  "poster": {
    "sheet": [297, 420],
    "orientation": "auto",
    "name": "James Webb Space Telescope",
    "shortName": "James Webb",
    "index": "PS—004",
    "category": "Space 04/05",
    "specs": ["Mirror 6.5 m", "Mass 6,161 kg", "Orbit L2", "Launch 25.12.2021"],
    "signature": ""
  }
}
```

`quaternion` is the model's orientation as seen on screen. `views` lists the
orientations drawn on the sheet, in reading order and all at one scale; leave it
empty for a single view. `poster.orientation` turns the card (`auto` picks whichever
way draws larger). `params` are the
dials in the app's panel (`strokeWidth` is the pen in mm). `poster.sheet` is the
real size of the card in mm. A blank `signature` becomes the stroke and ink count.
Defaults and validation live in `design.js`. "Save config" in the app writes this
file; "Load config" and the MCP `load_design` tool read it.

## In the app

The **Poster** section sets the sheet, name, short name, index, category and
facts. Tick **Show as poster** to see the composed sheet; Download SVG then saves
that sheet. Text sizes follow the pen width under Stroke, so set that to the line your pen really
draws (a fine-tip marker sold as 0.3 drew about 0.5 mm). Each letter is written in
one stroke, left to right.

**Add current view** captures the orientation in the 3D view. The Orientation
section has the six flat views and four slanted ones (front left, front right,
back left, back right, seen from above); any orientation you drag to works too.

In the saved SVG each view is its own layer, so Inkscape and plotter tools can
select, move or plot one view at a time. A layer is named by the view's label,
else its preset (`Front left`), else `View`, and numbered in plotting order:
`1 Side`, `2 Front`, `3 Lettering`. A typed label is also drawn under the view.
The ticks, name and text are the last layer.

On an AxiDraw the number is what selects a layer: in AxiDraw Control choose the
Layers tab and enter the number, or on the command line use `--mode layers --layer 3`.
Plotting everything runs the layers from lowest to highest. Add two, three or
four to draw them on one sheet. The arrangement is automatic: views keep their
order, every split into rows or columns is tried with the card both ways round,
and the one with the largest drawing wins. One model can therefore be saved as
several designs (one view, two views, four views) for the same listing.

The layout rules (margins, corner ticks, name fitting, pen-scaled text, view packing) are in
`poster.js` and are covered by `poster.test.js`. Output is paths only, in
millimetres: no text elements, no images, one stroke width.

## Over MCP

The sidecar serves MCP at `http://127.0.0.1:8787/mcp` whenever the app is open.
This repo's `.mcp.json` registers it for Claude Code. To use it from any folder:

```sh
claude mcp add --transport http --scope user sectionr http://127.0.0.1:8787/mcp
```

Without the app, run the sidecar on its own:

```sh
deno run -A --unstable-webgpu --v8-flags=--max-old-space-size=12000 server/main.js
```

| Tool | What it does |
| --- | --- |
| `get_design` | The current design, the model's parts, and the view and sheet presets |
| `update_design` | Merge a partial design, or set a `view` preset or `euler` angles |
| `render` | Compose the poster; returns a preview image and the numbers |
| `export` | Write the SVG and the design `.json` beside it |
| `load_design` | Replace the design with a saved one |

The app and MCP clients share one design. A change made over MCP appears in the
app window, and whatever is set up by hand in the app is what `get_design` returns.

## Notes

- **Local only.** The sidecar listens on 127.0.0.1 and rejects requests whose
  `Origin` is not the app itself, so a web page in a browser cannot reach it.
- **Fonts.** Archivo (extra bold) and IBM Plex Mono are fetched from Google Fonts on
  first use and cached in `~/.cache/sectionr/fonts`. Both are OFL-licensed.
- **Case.** Text is drawn as typed: the name in title case, facts in sentence case.
- **Hidden edges** are not drawn on posters: one pen, one line weight.
- **Maps** are not composed by this path yet; they still export from the map tab.
