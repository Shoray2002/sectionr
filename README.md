<img src="src-tauri/icons/128x128.png" width="72" alt="Sectionr icon">

# Sectionr

A desktop app for creating pen-plotter artwork from 3D models. The Tauri app
handles positioning, preview and SVG export; a bundled Deno sidecar computes
the model projections.

## Build on GitHub

The **Build macOS app** workflow runs **manually only**. Commits and pull requests
do not trigger builds. It tests the code, builds the app and its compute sidecar,
verifies the bundle, and uploads an Apple Silicon Mac installer.

From this repository, using an authenticated GitHub CLI:

```sh
gh workflow run build-macos.yml --ref main
```

To run from any directory:

```sh
gh workflow run build-macos.yml --repo Shoray2002/sectionr --ref main
```

Follow the run and download its installer:

```sh
gh run watch --repo Shoray2002/sectionr
gh run download RUN_ID --repo Shoray2002/sectionr --dir ./build-download
```

Replace `RUN_ID` with the ID shown in the run URL or by
`gh run list --repo Shoray2002/sectionr --workflow build-macos.yml`.
To build another branch, replace `main` in the run command with that branch.

You can also use [Actions → Build macOS app → Run workflow](https://github.com/Shoray2002/sectionr/actions/workflows/build-macos.yml).
Once the run succeeds, download its `sectionr-macos-arm64-…` artifact, unzip it,
and open the `.dmg` to install Sectionr. Downloads are kept for 30 days.

These personal builds are ad-hoc signed, not Apple-notarized; macOS may display
a security approval prompt. Intel Macs, Windows builds and automatic app updates
are not configured.

## Local development

Use Node 22, Deno 2.8.3 and Rust 1.96.0 (the versions used by the GitHub build).
On an Apple Silicon Mac with Xcode Command Line Tools installed:

```sh
npm ci
npm run tauri -- dev
```

## Build the DMG locally

```sh
npm run build:dmg
```

This runs `scripts/build-dmg.sh`, which:

1. Checks for Node, Deno, Rust and the Xcode Command Line Tools.
2. Runs the JavaScript and Deno tests (pass `--no-test` to skip them).
3. Builds the frontend and compiles the Deno sidecar into a standalone binary.
4. Builds the Tauri app and the `.dmg`, signed ad-hoc unless
   `APPLE_SIGNING_IDENTITY` names a Developer ID certificate.
5. Verifies the bundle's signature and architecture, then launches the bundled
   sidecar from outside the repo and makes it answer a health check and load a
   model, so a sidecar that cannot start fails the build.
6. Copies the installer to `output/sectionr-<version>-<arch>.dmg`.

The sidecar needs JIT entitlements under the hardened runtime
(`src-tauri/entitlements.plist`); without them V8 aborts at launch.

A downloaded ad-hoc build is quarantined by macOS and needs this once before
it opens:

```sh
xattr -cr /Applications/sectionr.app
```

To run the JavaScript tests:

```sh
node --test ./*.test.js scripts/clean-svg.test.js
deno run -A server/parallel-edges.test.js
```

See [SVG-CLEANUP.md](SVG-CLEANUP.md) for the export cleanup pass and the command
to clean existing Sectionr SVGs.

## Tracing a drawing

Photographed or scanned ink drawings do not need a 3D model:

```sh
npm run trace -- drawing.png drawing.svg
```

The script thresholds the ink against the local paper brightness (uneven
lighting is fine), thins it to a centerline skeleton, traces that into strokes,
and adds parallel passes wherever the ink is wider than the pen so heavy lines
keep their weight. It then runs the same cleanup and ordering as the app and
prints the plot estimate. `WEIGHT=0` gives a single-pass drawing (far fewer
strokes, uniform line); `PEN`, `SIDE`, `INK` and `GAP` are documented at the top
of `scripts/trace-image.js`. Input is an 8-bit PNG.

## Performance notes

The sidecar projects on the GPU (WebGPU) with edge extraction spread over worker
threads, and returns every segment tagged by model part. The app cleans strokes
(stitch, simplify, fit, dedupe, order) in Web Workers, visible and hidden ink in
parallel, so sliders and part toggles never block the UI; a newer request
terminates a stale one, and hidden ink is only cleaned while it is shown. On a
790k-triangle voxel model (1.1M visible segments) the visible cleanup takes
about 0.7 s and the hidden one about 1.8 s, down from 4.5 s and 27 s on the main
thread. Part toggles re-filter the cached projection instantly and re-project in
the background to reveal what the hidden part was covering.

In a plain browser (`npm run dev`) the native dialogs are unavailable; the dev
build exposes `window.sectionr` (`loadModelFromPath`, `generate`, `params`,
`rebuildLines`) to drive the section tab from the console.
