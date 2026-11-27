// The design engine: one design document in, one composed poster out. Holds the
// current design so the app and MCP clients work on the same thing.
import { buildPolylines, simplifyPoly, fitPolyline, cleanPlotterCurves } from "../linework.js";
import { sortPlotterCurves, formatDuration } from "../plotter.js";
import { composePoster } from "../poster.js";
import { defaultDesign, mergeDesign, projectionQuaternion, viewName } from "../design.js";
import { posterFonts } from "./fonts.js";
import { polysToPng } from "./png.js";

// host: { runModel(fn), loadModel(path), loadedPath(), projectCached(body), groups() }
export function createEngine(host) {
  let design = defaultDesign(), rev = 0;
  const cleaned = new Map(); // projection + cleanup settings -> strokes
  const subscribers = new Set();

  function setDesign(next, source) {
    design = next; rev++;
    for (const fn of subscribers) fn({ design, source, rev });
    return design;
  }

  // same stroke cleanup the app runs in its workers, so both produce one result
  function clean(vis, p) {
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < vis.length; i += 3) {
      if (vis[i] < minX) minX = vis[i]; if (vis[i] > maxX) maxX = vis[i];
      if (vis[i + 2] < minZ) minZ = vis[i + 2]; if (vis[i + 2] > maxZ) maxZ = vis[i + 2];
    }
    const dim = Math.max(maxX - minX, maxZ - minZ, 0) || 1, tolerance = dim * p.simplifyFrac / 100;
    const fitted = buildPolylines(vis, dim * 1e-4, dim * p.minLineFrac / 100)
      .map((q) => fitPolyline(simplifyPoly(q, (tolerance * (p.smoothCurves ? 0.25 : 1)) ** 2), p.smoothCurves ? tolerance * 0.75 : 0));
    return sortPlotterCurves(cleanPlotterCurves(fitted, dim * 1e-9, p.strokeWidth * dim / 300));
  }

  async function render(d = design) {
    if (!d.modelPath) throw new Error("The design has no model yet. Set modelPath first.");
    return host.runModel(async () => {
      if (host.loadedPath() !== d.modelPath) await host.loadModel(d.modelPath);
      const p = d.params, views = [];
      // no views listed = the single working orientation
      for (const v of d.views.length ? d.views : [{ quaternion: d.quaternion, label: "", scale: 1 }]) {
        const proj = await host.projectCached({
          quaternion: projectionQuaternion(v.quaternion), projectionStyle: p.projectionStyle, angleThreshold: p.angleThreshold,
          includeIntersectionEdges: p.includeIntersectionEdges, visibilityCull: p.visibilityCullMeshes,
          simplifyBudget: p.decimate ? p.simplifyBudget : 0, smooth: p.smooth, hiddenGroups: p.hiddenGroups,
        });
        const key = JSON.stringify([proj.key, p.minLineFrac, p.simplifyFrac, p.smoothCurves, p.strokeWidth]);
        if (!cleaned.has(key)) {
          if (cleaned.size >= 8) cleaned.delete(cleaned.keys().next().value);
          cleaned.set(key, clean(proj.vis, p));
        }
        views.push({ curves: cleaned.get(key), name: v.label || viewName(v.quaternion), label: v.label, scale: v.scale });
      }
      const out = composePoster({ ...d.poster, pen: p.strokeWidth, ink: p.visibleColor }, await posterFonts(), views);
      return { ...out, design: d };
    });
  }

  const summary = ({ stats, layout, design: d, signature, sheet, arrangement, layers }) => ({
    sheetMm: sheet, orientation: sheet[0] > sheet[1] ? "landscape" : "portrait", penMm: d.params.strokeWidth,
    views: Math.max(1, d.views.length), arrangement: `${arrangement.groups.join(" + ")} in ${arrangement.by}`, svgLayers: layers,
    strokes: stats.strokes, inkMetres: +(stats.penDownMm / 1000).toFixed(1), travelMetres: +(stats.penUpMm / 1000).toFixed(1),
    estimatedPlotTime: formatDuration(stats.seconds),
    name: { lines: layout.name.lines, sizeMm: +layout.name.size.toFixed(1), rule: layout.name.rule },
    specLines: layout.specs, signature,
    drawingBoxMm: [+layout.lineW.toFixed(1), +(layout.artBot - layout.artTop).toFixed(1)],
  });

  return {
    design: () => design,
    rev: () => rev,
    set: (next, source) => setDesign(mergeDesign(defaultDesign(), next, false), source),
    update: (patch, source) => setDesign(mergeDesign(design, patch), source),
    subscribe: (fn) => { subscribers.add(fn); return () => subscribers.delete(fn); },
    render,
    summary,
    preview: (out, width = 900) => polysToPng(out.polys, ...out.sheet, { width, pen: out.design.params.strokeWidth, ink: out.design.params.visibleColor, bg: out.design.params.previewBg }),
    parts: () => host.groups(),
  };
}
