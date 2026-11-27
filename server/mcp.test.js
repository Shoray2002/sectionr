// deno run -A server/mcp.test.js — the MCP wire protocol and the preview encoder, with a stand-in engine (no GPU)
import { createMcp } from "./mcp.js";
import { polysToPng } from "./png.js";
import { defaultDesign, mergeDesign, VIEWS } from "../design.js";

const assert = (ok, why) => { if (!ok) throw new Error(why); };
let design = defaultDesign();
const engine = {
  design: () => design,
  parts: () => [{ name: "body", tris: 12 }],
  update: (patch) => (design = mergeDesign(design, patch)),
  set: (d) => (design = mergeDesign(defaultDesign(), d, false)),
  render: () => Promise.resolve({ svg: "<svg/>", design, sheet: [100, 200] }),
  summary: () => ({ strokes: 1 }),
  preview: (_, width) => polysToPng([[10, 10, 90, 90]], 100, 200, { width }),
};
const mcp = createMcp(engine);
const send = async (body, method = "POST") => {
  const res = await mcp(new Request("http://localhost/mcp", { method, body: method === "POST" ? JSON.stringify(body) : undefined }), {});
  return { status: res.status, body: res.status === 200 ? await res.json() : null };
};
const tool = async (name, args) => (await send({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } })).body.result;

const init = await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
assert(init.body.result.protocolVersion === "2025-03-26" && init.body.result.capabilities.tools, "initialize echoes a supported version");
assert((await send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999-01-01" } })).body.result.protocolVersion === "2025-06-18", "unknown version falls back to the newest");
assert((await send({ jsonrpc: "2.0", method: "notifications/initialized" })).status === 202, "notifications get 202 and no body");
assert((await send(null, "GET")).status === 405, "only POST is served");
const names = (await send({ jsonrpc: "2.0", id: 2, method: "tools/list" })).body.result.tools.map((t) => t.name);
assert(names.join() === "get_design,update_design,render,export,load_design", "tool list");
assert((await send({ jsonrpc: "2.0", id: 3, method: "nope" })).body.error.code === -32601, "unknown method is a protocol error");

const updated = JSON.parse((await tool("update_design", { patch: { poster: { name: "Hubble" } }, view: "top" })).content[0].text);
assert(updated.poster.name === "Hubble" && Math.abs(updated.quaternion[0] - VIEWS.top[0]) < 1e-9, "patch and view both apply");
const typo = await tool("update_design", { patch: { poster: { nmae: "x" } } });
assert(typo.isError && typo.content[0].text.includes("poster.nmae"), "a wrong field is a tool error that names the field");
assert((await tool("update_design", { view: "sideways" })).isError, "unknown view is rejected");
assert((await tool("export", { path: "relative.svg" })).isError, "export needs an absolute .svg path");

const shot = await tool("render", { width: 60 });
assert(shot.content[0].type === "image" && shot.content[0].mimeType === "image/png", "render returns an image");
const png = Uint8Array.from(atob(shot.content[0].data), (c) => c.charCodeAt(0)), view = new DataView(png.buffer);
assert([137, 80, 78, 71].every((b, i) => png[i] === b), "PNG signature");
assert(view.getUint32(16) === 60 && view.getUint32(20) === 120, "preview keeps the sheet's proportions");
console.log("mcp: handshake, tool errors and PNG preview passed");
