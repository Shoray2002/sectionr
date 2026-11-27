// sectionr compute sidecar — runs the edge-projection pipeline headless in a
// full-RAM Deno process (the browser tab can't hold 10M-tri models). The Tauri
// frontend talks to this over localhost HTTP.
//
// Run: deno run -A --unstable-webgpu --v8-flags=--max-old-space-size=12000 server/main.js [port]
//
// Endpoints (all CORS-open, local only):
//   GET  /health          -> "ok"
//   POST /load   {path}    -> loads full-res model from disk, keeps it in RAM,
//                             returns a decimated display proxy (binary geometry)
//   GET  /groups          -> [{name, tris}] mesh groups of the loaded model (OBJ g/o, glTF nodes)
//   POST /project {quaternion:[x,y,z,w], angleThreshold, includeIntersectionEdges, hiddenGroups:[name]}
//                          -> applies orientation, projects, returns line segments (binary),
//                             with per-part ranges so the frontend can hide parts without re-projecting
//   GET  /gfont?family=X   -> full TTF bytes for a Google Font (the webview can't:
//                             browsers get subsetted woff2, which opentype.js can't parse)
//   GET/PUT /design       -> the current design document (see ../design.js)
//   GET  /design/events   -> server-sent events when an MCP client changes it
//   POST /compose (design, or empty for the current one) -> {svg, summary}
//   POST /mcp             -> MCP tools for driving all of the above (see mcp.js)
//   POST /overpass (body = Overpass QL) -> OSM JSON, tried against public
//                             mirrors (browser fetches get flaky 406s from overpass-api.de)

import * as THREE from "three/webgpu";
import { ProjectionGenerator, MeshVisibilityCuller } from "three-edge-projection/webgpu";
import { GLTFLoader } from "../node_modules/three/examples/jsm/loaders/GLTFLoader.js";
import { STLLoader } from "../node_modules/three/examples/jsm/loaders/STLLoader.js";
import { OBJLoader } from "../node_modules/three/examples/jsm/loaders/OBJLoader.js";
import { MeshoptDecoder } from "../node_modules/three/examples/jsm/libs/meshopt_decoder.module.js";
import { makeDracoLoader } from "./draco.js";
import { mergeVertices, mergeGeometries } from "../node_modules/three/examples/jsm/utils/BufferGeometryUtils.js";
import { MeshoptSimplifier } from "meshoptimizer";
import { projectionSettings } from "../plotter.js";
import { ParallelEdges } from "./parallel-edges.js";
import { createEngine } from "./engine.js";
import { createMcp } from "./mcp.js";
import { defaultDesign, mergeDesign } from "../design.js";

// three starts an internal rAF loop on init(); Deno has no rAF / DOM. Stub them.
// Fire ASAP (not at 16ms): the projection's nextFrame() yields between every compute
// job, and the browser is vsync-capped to 16ms per yield — firing immediately here
// makes the headless run *faster* than the browser, esp. on big multi-batch models.
globalThis.requestAnimationFrame ??= (cb) => setTimeout(() => cb(performance.now()), 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);

// stdout/stderr can be a broken pipe when the sidecar is launched as a bundled
// app (no tty / parent not draining the pipe); writes then throw EIO (os error 5).
// Never let a log line abort a request.
const log = ( ...a ) => { try { console.log( ...a ); } catch { /* ignore broken pipe */ } };
const logErr = ( ...a ) => { try { console.error( ...a ); } catch { /* ignore broken pipe */ } };

const PROXY_BUDGET = 200_000; // display proxy triangle budget

if (!navigator.gpu) {
  logErr("FATAL: navigator.gpu unavailable — run with --unstable-webgpu");
  Deno.exit(1);
}

// compute-only renderer: stub canvas so three never reaches for document
const stubCanvas = { setAttribute() {}, getContext: () => null, addEventListener() {}, removeEventListener() {}, style: {}, width: 1, height: 1 };
const renderer = new THREE.WebGPURenderer({ antialias: false, canvas: stubCanvas });
await renderer.init();

let fullRes = null;   // currently loaded full-resolution Object3D (pivot Group)
let projCache = null; // cached projection input: { budget, smooth, pivot }
const parallelEdges = new ParallelEdges();
let loadedPath = null;     // file behind fullRes
const projections = new Map(); // key -> { key, vis, hid, parts }; a multi-view sheet needs several at once
// The loaded model and workers belong to one operation at a time. Requests from
// the app and from MCP clients queue here instead of colliding.
let modelLock = Promise.resolve();
function lockModel() {
  let release;
  const previous = modelLock;
  modelLock = new Promise((r) => (release = r));
  return previous.then(() => release);
}

function disposeObject(obj) {
  obj?.traverse?.((o) => { if (o.isMesh) o.geometry?.dispose?.(); });
}

// --- loading ---------------------------------------------------------------

async function parseModel(path) {
  if (path.startsWith("sphere:")) {
    // test hook: synthetic mesh, no file needed
    const seg = Number(path.slice(7)) || 200;
    return new THREE.Mesh(new THREE.SphereGeometry(1, seg, seg), new THREE.MeshStandardMaterial());
  }

  const bytes = await Deno.readFile(path);
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const ext = path.split(".").pop().toLowerCase();

  if (ext === "stl") {
    return new THREE.Mesh(new STLLoader().parse(ab), new THREE.MeshStandardMaterial());
  }
  if (ext === "obj") {
    return new OBJLoader().parse(new TextDecoder().decode(bytes));
  }
  if (ext === "glb" || ext === "gltf") {
    const loader = new GLTFLoader();
    await MeshoptDecoder.ready;
    loader.setMeshoptDecoder(MeshoptDecoder);
    loader.setDRACOLoader(makeDracoLoader());
    return await new Promise((res, rej) => loader.parse(ab, "", (g) => res(g.scene), rej));
  }
  throw new Error(`unsupported format: .${ext}`);
}

function triangleCount(obj) {
  let n = 0;
  obj.traverse((o) => { if (o.isMesh) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; });
  return n | 0;
}

// merge all meshes into one position-only geometry in world space
function mergedPositions(obj) {
  obj.updateMatrixWorld(true);
  const list = [];
  obj.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone());
    g.applyMatrix4(o.matrixWorld);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute("position", g.getAttribute("position").clone());
    list.push(pg);
    g.dispose();
  });
  if (list.length === 0) throw new Error("model has no meshes");
  return list.length === 1 ? list[0] : mergeGeometries(list, false);
}

// meshopt-decimate an indexed geometry's index down to a triangle budget (in place)
async function decimate(geo, budget) {
  const tris = geo.index.count / 3;
  if (!budget || budget >= tris) return geo;
  await MeshoptSimplifier.ready;
  const verts = geo.attributes.position.array;
  const index = geo.index.array instanceof Uint32Array ? geo.index.array : new Uint32Array(geo.index.array);
  const target = Math.max(3, Math.floor((index.length * (budget / tris)) / 3) * 3);
  const [simp] = MeshoptSimplifier.simplify(index, verts, 3, target, 1.0, ["LockBorder"]);
  if (simp.length >= 3 && simp.length < index.length) geo.setIndex(new THREE.BufferAttribute(new Uint32Array(simp), 1));
  return geo;
}

// build a decimated, welded, indexed proxy for display
async function buildProxy(obj) {
  const geo = await decimate(mergeVertices(mergedPositions(obj)), PROXY_BUDGET);
  geo.computeVertexNormals();
  return geo;
}

// Taubin (λ|μ) mesh smoothing on an indexed position geometry, in place. A
// low-pass over the surface: high-frequency tessellation facets flatten toward
// coplanar (so they fall below the edge-angle threshold) while coherent feature
// ridges survive. λ>0 then μ<0 each pass cancels Laplacian shrinkage.
//
// Feature-preserving: vertices on creases sharper than creaseDeg and on open
// boundaries stay put, so facets flatten but real corners (mirror segments,
// chamfers, panel edges) are never rounded into curves.
function taubinSmooth(geo, iters, creaseDeg = 30, lambda = 0.5, mu = -0.53) {
  const px = geo.attributes.position.array;
  const idx = geo.index.array;
  const n = px.length / 3;
  // one-ring adjacency (duplicates allowed — acts as valence weighting, fine here)
  const nbr = Array.from({ length: n }, () => []);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i], b = idx[i + 1], c = idx[i + 2];
    nbr[a].push(b, c); nbr[b].push(a, c); nbr[c].push(a, b);
  }
  const locked = lockedVertices(px, idx, n, creaseDeg);
  const tmp = new Float32Array(px.length);
  const step = (f) => {
    for (let v = 0; v < n; v++) {
      const ns = nbr[v], k = ns.length;
      if (!k || locked[v]) { tmp[v * 3] = px[v * 3]; tmp[v * 3 + 1] = px[v * 3 + 1]; tmp[v * 3 + 2] = px[v * 3 + 2]; continue; }
      let sx = 0, sy = 0, sz = 0;
      for (let j = 0; j < k; j++) { const w = ns[j] * 3; sx += px[w]; sy += px[w + 1]; sz += px[w + 2]; }
      tmp[v * 3] = px[v * 3] + f * (sx / k - px[v * 3]);
      tmp[v * 3 + 1] = px[v * 3 + 1] + f * (sy / k - px[v * 3 + 1]);
      tmp[v * 3 + 2] = px[v * 3 + 2] + f * (sz / k - px[v * 3 + 2]);
    }
    px.set(tmp);
  };
  for (let it = 0; it < iters; it++) { step(lambda); step(mu); }
  geo.attributes.position.needsUpdate = true;
}

// vertices on edges whose faces meet at >= creaseDeg, on open boundaries, or on
// non-manifold edges. Welded index assumed (mergeVertices), so edges are shared.
function lockedVertices(px, idx, n, creaseDeg) {
  const locked = new Uint8Array(n);
  const faceN = new Float32Array(idx.length);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = px[b] - px[a], uy = px[b + 1] - px[a + 1], uz = px[b + 2] - px[a + 2];
    const vx = px[c] - px[a], vy = px[c + 1] - px[a + 1], vz = px[c + 2] - px[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    faceN[i] = nx / len; faceN[i + 1] = ny / len; faceN[i + 2] = nz / len;
  }
  const cosCrease = Math.cos(creaseDeg * Math.PI / 180);
  const edgeFace = new Map(); // a*n+b (a<b) -> first face, -1 once paired
  for (let i = 0; i < idx.length; i += 3) for (let e = 0; e < 3; e++) {
    const a = idx[i + e], b = idx[i + (e + 1) % 3];
    const key = a < b ? a * n + b : b * n + a;
    const prev = edgeFace.get(key);
    if (prev === undefined) { edgeFace.set(key, i); continue; }
    if (prev === -1) { locked[a] = locked[b] = 1; continue; }
    const dot = faceN[prev] * faceN[i] + faceN[prev + 1] * faceN[i + 1] + faceN[prev + 2] * faceN[i + 2];
    if (dot < cosCrease) locked[a] = locked[b] = 1;
    edgeFace.set(key, -1);
  }
  for (const [key, f] of edgeFace) if (f !== -1) locked[Math.floor(key / n)] = locked[key % n] = 1;
  return locked;
}

// build the projection input (welded, optionally decimated then smoothed) wrapped
// in a centered pivot. fullRes is forced to identity first so the merge isn't
// baked with a prior orientation; the caller sets the pivot's quaternion after.
async function buildProjInput(budget, smooth, crease) {
  fullRes.quaternion.identity();
  fullRes.updateMatrixWorld(true);
  let geo = mergeVertices(mergedPositions(fullRes));
  if (budget > 0) geo = await decimate(geo, budget);
  if (smooth > 0) taubinSmooth(geo, smooth, crease);
  const pivot = new THREE.Group();
  pivot.add(new THREE.Mesh(geo, new THREE.MeshStandardMaterial()));
  return pivot;
}

// --- projection ------------------------------------------------------------

async function project(quat, { projectionStyle = "detailed", angleThreshold = 50, includeIntersectionEdges = false, visibilityCull = false, simplifyBudget = 0, smooth = 0, hiddenGroups = [] } = {}) {
  if (!fullRes) throw new Error("no model loaded");

  // hidden groups stay loaded but invisible: the generator, culler and merge all skip them
  const hidden = new Set(hiddenGroups);
  fullRes.traverse((o) => { if (o.isMesh) o.visible = !hidden.has(o.name); });
  const hiddenKey = [...hidden].sort().join("\n");

  // pick projection input. budget=0 & smooth=0 -> project fullRes directly (avoids
  // an expensive weld of the full mesh). Otherwise build & cache a processed copy.
  const budget = simplifyBudget > 0 ? simplifyBudget : 0;
  smooth = smooth | 0;
  const settings = projectionSettings(projectionStyle, angleThreshold, includeIntersectionEdges);
  // smoothing never erases a crease the projection would draw; cap at 30° so
  // styles with a high edge angle still keep ordinary corners
  const crease = Math.min(settings.angleThreshold, 30);
  let target = fullRes;
  if (budget > 0 || smooth > 0) {
    if (!projCache || projCache.budget !== budget || projCache.smooth !== smooth || projCache.crease !== crease || projCache.hiddenKey !== hiddenKey) {
      disposeObject(projCache?.pivot);
      projCache = { budget, smooth, crease, hiddenKey, pivot: await buildProjInput(budget, smooth, crease) };
    }
    target = projCache.pivot;
  }

  // target is a pivot Group centered on the model; rotating it spins about the center.
  target.quaternion.set(quat[0], quat[1], quat[2], quat[3]);
  target.updateMatrixWorld(true);

  const gen = new ProjectionGenerator(renderer);
  gen.includeIntersectionEdges = settings.includeIntersectionEdges;
  gen.angleThreshold = settings.angleThreshold;
  gen.batchSize = 1_000_000; // fewer GPU jobs/readbacks than the 100k default

  // the visibility epsilon must scale with the model: the library default is
  // absolute (5e-5), which is ~zero for a car exported in millimeters and makes
  // every on-surface edge's occlusion test degenerate (dashed/flickering lines).
  const diag = new THREE.Box3().setFromObject(target).getSize(new THREE.Vector3()).length();
  gen.yOffset = Math.max(5e-5, diag * 2e-5);

  // optionally drop meshes/faces not visible from the projection direction
  const input = visibilityCull ? await new MeshVisibilityCuller(renderer, { pixelsPerMeter: 0.1 }).cull(target) : target;

  const result = await gen.generate(input, {
    onProgress: () => {},
    getEdges: (scene, generator) => parallelEdges.getEdges(scene, generator),
  });
  // per-mesh float ranges into the default-order line geometry (2 vertices x 3 floats per segment)
  const parts = [];
  for (const mesh of result.visibleEdges.meshToSegments.keys()) {
    const v = result.visibleEdges.getRangeForMesh(mesh), h = result.hiddenEdges.getRangeForMesh(mesh);
    parts.push({ name: mesh.name, vis: [v.start * 3, v.count * 3], hid: [h.start * 3, h.count * 3] });
  }
  return {
    vis: result.visibleEdges.getLineGeometry().attributes.position.array,
    hid: result.hiddenEdges.getLineGeometry().attributes.position.array,
    parts,
  };
}

// --- binary wire format ----------------------------------------------------
// proxy:   [u32 vertCount][u32 indexCount][f32 positions...][u32 index...]
// project: [u32 jsonBytes][json parts, padded to 4][u32 visFloats][u32 hidFloats][f32 vis...][f32 hid...]

function packProxy(geo) {
  const pos = geo.attributes.position.array;
  const idx = geo.index.array instanceof Uint32Array ? geo.index.array : new Uint32Array(geo.index.array);
  const out = new Uint8Array(8 + pos.byteLength + idx.byteLength);
  new Uint32Array(out.buffer, 0, 2).set([pos.length / 3, idx.length]);
  new Uint8Array(out.buffer, 8, pos.byteLength).set(new Uint8Array(pos.buffer, pos.byteOffset, pos.byteLength));
  new Uint8Array(out.buffer, 8 + pos.byteLength, idx.byteLength).set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength));
  return out;
}

function packProject(vis, hid, parts) {
  const json = new TextEncoder().encode(JSON.stringify(parts));
  const head = 4 + ((json.length + 3) & ~3);
  const out = new Uint8Array(head + 8 + vis.byteLength + hid.byteLength);
  new Uint32Array(out.buffer, 0, 1)[0] = json.length;
  out.set(json, 4);
  new Uint32Array(out.buffer, head, 2).set([vis.length, hid.length]);
  out.set(new Uint8Array(vis.buffer, vis.byteOffset, vis.byteLength), head + 8);
  out.set(new Uint8Array(hid.buffer, hid.byteOffset, hid.byteLength), head + 8 + vis.byteLength);
  return out;
}

// --- server ----------------------------------------------------------------

async function loadModel(path) {
  const t0 = performance.now();
  const obj = await parseModel(path);
  // center the model in a pivot Group so frontend rotation spins about its center
  // and the projected lines overlay the displayed proxy.
  obj.updateMatrixWorld(true);
  const c = new THREE.Box3().setFromObject(obj).getCenter(new THREE.Vector3());
  obj.position.sub(c);
  const pivot = new THREE.Group();
  pivot.add(obj);
  pivot.updateMatrixWorld(true);
  parallelEdges.dispose();
  disposeObject(fullRes);
  disposeObject(projCache?.pivot);
  projCache = null;
  fullRes = pivot;
  loadedPath = path;
  projections.clear();
  const tris = triangleCount(fullRes);
  const proxy = await buildProxy(fullRes);
  log(`loaded ${path} — ${tris.toLocaleString()} tris, proxy ${proxy.index.count / 3 | 0} tris (${(performance.now() - t0).toFixed(0)}ms)`);
  return { tris, proxy };
}

function modelGroups() {
  const tris = new Map();
  fullRes?.traverse((o) => { if (o.isMesh) tris.set(o.name, (tris.get(o.name) ?? 0) + triangleCount(o)); });
  return [...tris].map(([name, tris]) => ({ name, tris })).sort((a, b) => b.tris - a.tris);
}

// The app and the engine often ask for the same projection back to back (the app
// redraws after an MCP change), and a multi-view sheet reuses its views when only
// the text changes, so the most recent few are kept.
async function projectCached(body) {
  const key = JSON.stringify([loadedPath, (body.quaternion ?? [0, 0, 0, 1]).map((n) => +n.toFixed(9)), body.projectionStyle ?? "detailed", body.angleThreshold ?? 50,
    !!body.includeIntersectionEdges, !!body.visibilityCull, body.simplifyBudget || 0, body.smooth | 0, [...(body.hiddenGroups ?? [])].sort()]);
  const hit = projections.get(key);
  if (hit) return hit;
  const t0 = performance.now();
  const { vis, hid, parts } = await project(body.quaternion ?? [0, 0, 0, 1], body);
  log(`projected — ${vis.length / 6 | 0} vis + ${hid.length / 6 | 0} hidden segs (${(performance.now() - t0).toFixed(0)}ms)`);
  if (projections.size >= 8) projections.delete(projections.keys().next().value);
  const kept = { key, vis, hid, parts };
  projections.set(key, kept);
  return kept;
}

async function runModel(fn) {
  const release = await lockModel();
  try { return await fn(); } catch (e) { parallelEdges.dispose(); throw e; } finally { release(); }
}

const engine = createEngine({ runModel, loadModel, loadedPath: () => loadedPath, projectCached, groups: modelGroups });
const mcp = createMcp(engine);
// Browsers send an Origin header; local tools do not. Only the app's own pages may
// call this server, so a website open in a browser cannot reach the model or files.
const TRUSTED_ORIGIN = /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost|https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/;

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*", "Access-Control-Expose-Headers": "*" };
const port = Number(Deno.args[0]) || 8787;

Deno.serve({ port, hostname: "127.0.0.1", onListen: () => log(`sectionr sidecar on http://127.0.0.1:${port}`) }, async (req) => {
  const origin = req.headers.get("origin");
  if (origin && !TRUSTED_ORIGIN.test(origin)) return new Response("forbidden origin", { status: 403 });
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const { pathname, searchParams } = new URL(req.url);
  const json = (value) => new Response(JSON.stringify(value), { headers: { ...CORS, "Content-Type": "application/json" } });
  // Keep map, font and health requests available while the CPU workers are running.
  const modelRequest = req.method === "POST" && (pathname === "/load" || pathname === "/project");
  const release = modelRequest ? await lockModel() : null;
  try {
    if (pathname === "/health") return new Response("ok", { headers: CORS });

    if (pathname === "/gfont") {
      const family = searchParams.get("family") ?? "";
      // a plain UA makes Google serve one full-coverage TTF instead of subsetted woff2
      const css = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}`, { headers: { "User-Agent": "curl/8" } });
      if (!css.ok) return new Response("not found on Google Fonts", { status: 404, headers: CORS });
      const url = (await css.text()).match(/url\((https:[^)]+)\)/)?.[1];
      if (!url) return new Response("no font url in css", { status: 502, headers: CORS });
      return new Response(await (await fetch(url)).arrayBuffer(), { headers: { ...CORS, "Content-Type": "font/ttf" } });
    }

    if (pathname === "/overpass" && req.method === "POST") {
      // proxy for the map tab: overpass-api.de's gateways intermittently 406
      // browser fetches (bot filtering) and public mirrors 504 under load, so
      // query from here with a clean UA, cycling mirrors over two rounds.
      // Streamed 200 with whitespace heartbeats (valid leading JSON) — the
      // webview kills responses silent for ~60s, and slow mirrors take longer.
      // On total failure the body is {"error": ...}; the frontend checks it.
      // Successful responses are cached on disk keyed by the query hash, so
      // the same frame re-fetches instantly and survives app restarts.
      // ponytail: no eviction — a few MB per area, clear ~/.cache/sectionr by hand
      const query = await req.text();
      const dir = `${Deno.env.get("HOME") ?? "."}/.cache/sectionr`;
      const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(query));
      const file = `${dir}/overpass-${[...new Uint8Array(digest)].slice(0, 12).map((b) => b.toString(16).padStart(2, "0")).join("")}.json`;
      try {
        return new Response(await Deno.readFile(file), { headers: { ...CORS, "Content-Type": "application/json", "X-Cache": "hit" } });
      } catch { /* miss */ }
      const MIRRORS = [
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        "https://overpass.private.coffee/api/interpreter",
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
      ];
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        async start(c) {
          const hb = setInterval(() => { try { c.enqueue(enc.encode(" ")); } catch { clearInterval(hb); } }, 10_000);
          const errs = [];
          try {
            for (let round = 0; round < 2; round++) for (const base of MIRRORS) {
              try {
                // bound the wait for headers, not the transfer — aborting a
                // slow 16MB body mid-pipe would corrupt the client's JSON
                const ctl = new AbortController();
                const ttfb = setTimeout(() => ctl.abort(new DOMException("no response in 60s", "TimeoutError")), 60_000);
                const res = await fetch(base, {
                  method: "POST",
                  headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "sectionr/0.1 (plotted.shop poster tool)" },
                  body: "data=" + encodeURIComponent(query),
                  signal: ctl.signal,
                }).finally(() => clearTimeout(ttfb));
                if (!res.ok) {
                  await res.body?.cancel();
                  errs.push(`${new URL(base).host} ${res.status}`);
                  continue;
                }
                clearInterval(hb);
                const chunks = [];
                for await (const chunk of res.body) { chunks.push(chunk); c.enqueue(chunk); }
                c.close();
                await Deno.mkdir(dir, { recursive: true });
                await Deno.writeFile(file, new Uint8Array(await new Blob(chunks).arrayBuffer()));
                return;
              } catch (e) { errs.push(`${new URL(base).host} ${e?.message ?? e}`); }
            }
            c.enqueue(enc.encode(JSON.stringify({ error: "all Overpass mirrors failed: " + errs.join(", ") })));
          } catch { /* client hung up mid-stream */ }
          clearInterval(hb);
          try { c.close(); } catch { /* already closed */ }
        },
      });
      return new Response(stream, { headers: { ...CORS, "Content-Type": "application/json", "X-Cache": "miss" } });
    }

    if (pathname === "/load" && req.method === "POST") {
      const { path } = await req.json();
      const { tris, proxy } = await loadModel(path);
      return new Response(packProxy(proxy), { headers: { ...CORS, "Content-Type": "application/octet-stream", "X-Full-Tris": String(tris) } });
    }

    if (pathname === "/groups" && req.method === "GET") return json(modelGroups());

    if (pathname === "/project" && req.method === "POST") {
      const { vis, hid, parts } = await projectCached(await req.json());
      return new Response(packProject(vis, hid, parts), { headers: { ...CORS, "Content-Type": "application/octet-stream" } });
    }

    if (pathname === "/design" && req.method === "GET") return json({ design: engine.design(), rev: engine.rev() });
    if (pathname === "/design" && req.method === "PUT") { engine.set(await req.json(), "app"); return json({ rev: engine.rev() }); }

    if (pathname === "/design/events") {
      const enc = new TextEncoder();
      let off, beat;
      const stream = new ReadableStream({
        start(c) {
          const stop = () => { off?.(); clearInterval(beat); };
          const send = (chunk) => { try { c.enqueue(enc.encode(chunk)); } catch { stop(); } };
          off = engine.subscribe((m) => { if (m.source !== "app") send(`data: ${JSON.stringify(m)}\n\n`); });
          beat = setInterval(() => send(": keep-alive\n\n"), 15_000);
        },
        cancel() { off?.(); clearInterval(beat); },
      });
      return new Response(stream, { headers: { ...CORS, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
    }

    if (pathname === "/compose" && req.method === "POST") {
      const body = await req.text();
      const out = await engine.render(body ? mergeDesign(defaultDesign(), JSON.parse(body), false) : undefined);
      return json({ svg: out.svg, summary: engine.summary(out) });
    }

    if (pathname === "/mcp") return mcp(req, CORS);

    return new Response("not found", { status: 404, headers: CORS });
  } catch (e) {
    if (modelRequest) parallelEdges.dispose();
    logErr(e);
    return new Response(String(e?.stack || e), { status: 500, headers: CORS });
  } finally {
    release?.();
  }
});
