# Posters and remote control

Sectionr composes finished posters in the plotted.shop design language and can
be driven by an AI agent over MCP. Both work from one **design** document.

## The design document

```json
{
  "modelPath": "/path/to/model.glb",
  "quaternion": [0, 0, 0, 1],
  "params": { "projectionStyle": "plotter", "strokeWidth": 0.3, "hiddenGroups": [] },
  "poster": {
    "sheet": [297, 420],
    "name": "James Webb Space Telescope",
    "shortName": "James Webb",
    "index": "PS—004",
    "category": "Space 04/05",
    "specs": ["Mirror 6.5 m", "Mass 6,161 kg", "Orbit L2", "Launch 25.12.2021"],
    "signature": ""
  }
}
```

`quaternion` is the model's orientation as seen on screen. `params` are the
dials in the app's panel (`strokeWidth` is the pen in mm). `poster.sheet` is the
real size of the card in mm. A blank `signature` becomes the stroke and ink count.
Defaults and validation live in `design.js`. "Save config" in the app writes this
file; "Load config" and the MCP `load_design` tool read it.

## In the app

The **Poster** section sets the sheet, name, short name, index, category and
facts. Tick **Show as poster** to see the composed sheet; Download SVG then saves
that sheet. Text sizes follow the pen width under Stroke.

The layout rules (margins, corner ticks, name fitting, pen-scaled text) are in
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
