// MCP endpoint (Streamable HTTP, stateless JSON responses) so an agent can drive
// the same design the app is showing. Mounted at /mcp by main.js.
import { VIEWS, SHEETS, DEFAULT_PARAMS, DEFAULT_POSTER, eulerToQuaternion } from "../design.js";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const INSTRUCTIONS = `Sectionr turns a 3D model into a pen-plotter poster in the plotted.shop design language.
One "design" document holds everything: modelPath, quaternion (on-screen orientation), params (projection and pen) and poster (sheet, name, facts).
Typical flow: get_design, update_design (set modelPath, a view, then poster text), render to look at it, adjust, export.
The app window, if open, follows every change.`;

const TOOLS = [
  {
    name: "get_design",
    description: "Read the current design, the loaded model's parts (name and triangle count), and the available view and sheet presets. Call this first.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "update_design",
    description: `Change the design. Give any of: patch (partial design, merged in), view (a preset orientation) or euler (degrees).
patch fields: modelPath (absolute path to .glb/.gltf/.obj/.stl), quaternion [x,y,z,w], views [...], params {${Object.keys(DEFAULT_PARAMS).join(", ")}}, poster {${Object.keys(DEFAULT_POSTER).join(", ")}}.
Useful params: projectionStyle "outline" | "plotter" | "detailed"; angleThreshold 1-90 (detailed only, higher = fewer edges); strokeWidth = pen width in mm (0.05-2); hiddenGroups = part names to leave out; minLineFrac drops short strokes; smooth > 0 flattens facets.
views: a list of up to six orientations drawn on one sheet at the same scale, in reading order, e.g. [{"view":"left","label":"Side"},{"view":"top"}]. Each takes view, euler or quaternion, an optional label, and an optional scale below 1 for a smaller inset. Leave views empty for a single view using the working orientation. The SVG layers are numbered in plotting order: "1 Corners" (the four corner ticks, a check that the pen reaches every corner), an unnumbered "!" layer that makes AxiDraw pause there in a full plot, then one layer per view named by its label, else its preset, else "View" ("2 Side", "3 Front left"), and the lettering last. AxiDraw plots a single layer by its number. The arrangement is chosen automatically for the largest drawing.
poster.orientation is auto (default: turn the card whichever way draws larger), portrait or landscape.
poster.sheet is [width, height] in mm of the actual card. poster.specs is a list of three or four short facts. Text is drawn exactly as typed: write the name in title case and facts in sentence case ("Mirror 6.5 m"). Leave poster.signature blank for the automatic stroke and ink count.
Unknown fields are rejected. Returns the full design.`,
    inputSchema: {
      type: "object",
      properties: {
        patch: { type: "object", description: "Partial design to merge in." },
        view: { type: "string", enum: Object.keys(VIEWS), description: "Preset orientation of the model as seen on the sheet." },
        euler: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Orientation in degrees [tilt about X, turn about Y, roll about Z]. Overrides view." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "render",
    description: "Project the model, clean the strokes and compose the poster for the current design. Returns a preview image and the numbers: strokes, metres of ink, estimated plot time, how the name was fitted. Slow on heavy models the first time; repeat renders reuse the projection when only poster text changes.",
    inputSchema: { type: "object", properties: { width: { type: "integer", minimum: 300, maximum: 2400, description: "Preview width in pixels. Default 1000." } }, additionalProperties: false },
  },
  {
    name: "export",
    description: "Write the composed poster as a plottable SVG (paths only, millimetre units) and the design as a .json file beside it. Refuses to replace an existing file unless overwrite is true.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Absolute path ending in .svg" }, overwrite: { type: "boolean" } }, required: ["path"], additionalProperties: false },
  },
  {
    name: "load_design",
    description: "Replace the current design with one saved earlier (the .json written by export, or a config saved from the app).",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "Absolute path to the design .json" } }, required: ["path"], additionalProperties: false },
  },
];

const text = (t) => ({ type: "text", text: typeof t === "string" ? t : JSON.stringify(t, null, 2) });
function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function createMcp(engine) {
  const tools = {
    get_design: () => [text({ design: engine.design(), parts: engine.parts(), views: Object.keys(VIEWS), sheets: SHEETS })],
    update_design: ({ patch, view, euler }) => {
      const p = structuredClone(patch ?? {});
      if (view) { if (!VIEWS[view]) throw new Error(`unknown view "${view}". Use one of: ${Object.keys(VIEWS).join(", ")}`); p.quaternion = VIEWS[view]; }
      if (euler) p.quaternion = eulerToQuaternion(...euler);
      return [text(engine.update(p, "mcp"))];
    },
    render: async ({ width = 1000 }) => {
      const out = await engine.render();
      return [{ type: "image", data: base64(await engine.preview(out, width)), mimeType: "image/png" }, text(engine.summary(out))];
    },
    export: async ({ path, overwrite = false }) => {
      if (!path.startsWith("/") || !path.toLowerCase().endsWith(".svg")) throw new Error("path must be absolute and end in .svg");
      const json = path.replace(/\.svg$/i, ".json");
      if (!overwrite) for (const f of [path, json]) { try { await Deno.stat(f); throw new Error(`${f} already exists. Pass overwrite: true to replace it.`); } catch (e) { if (!(e instanceof Deno.errors.NotFound)) throw e; } }
      const out = await engine.render();
      await Deno.mkdir(path.slice(0, path.lastIndexOf("/")) || "/", { recursive: true });
      await Deno.writeTextFile(path, out.svg);
      await Deno.writeTextFile(json, JSON.stringify(out.design, null, 2) + "\n");
      return [text({ svg: path, design: json, ...engine.summary(out) })];
    },
    load_design: async ({ path }) => [text(engine.set(JSON.parse(await Deno.readTextFile(path)), "mcp"))],
  };

  async function answer(msg) {
    const { id, method, params } = msg ?? {};
    if (id === undefined || id === null) return null; // a notification: nothing to say
    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return ok({ protocolVersion: VERSIONS.includes(params?.protocolVersion) ? params.protocolVersion : VERSIONS[0], capabilities: { tools: {} }, serverInfo: { name: "sectionr", version: "0.1.0" }, instructions: INSTRUCTIONS });
    if (method === "ping") return ok({});
    if (method === "tools/list") return ok({ tools: TOOLS });
    if (method === "tools/call") {
      const fn = tools[params?.name];
      if (!fn) return { jsonrpc: "2.0", id, error: { code: -32602, message: `unknown tool: ${params?.name}` } };
      try {
        return ok({ content: await fn(params.arguments ?? {}) });
      } catch (e) {
        return ok({ content: [text(String(e?.message ?? e))], isError: true });
      }
    }
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `method not found: ${method}` } };
  }

  return async function handle(req, headers) {
    if (req.method !== "POST") return new Response("POST JSON-RPC here", { status: 405, headers: { ...headers, Allow: "POST" } });
    let body;
    try { body = await req.json(); } catch { return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, { status: 400, headers }); }
    const replies = Array.isArray(body) ? (await Promise.all(body.map(answer))).filter(Boolean) : await answer(body);
    if (!replies || (Array.isArray(replies) && !replies.length)) return new Response(null, { status: 202, headers });
    return Response.json(replies, { headers });
  };
}
