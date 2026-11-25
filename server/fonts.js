// The two poster faces, parsed for outlining. Fetched from Google Fonts once and
// kept on disk, so composing works offline afterwards. Both are OFL-licensed.
import * as opentypeNS from "../node_modules/opentype.js/dist/opentype.mjs";

const opentype = opentypeNS.default ?? opentypeNS;
const FACES = { display: "Archivo:wght@800", mono: "IBM+Plex+Mono:wght@400" };
const dir = `${Deno.env.get("HOME") ?? "."}/.cache/sectionr/fonts`;
let parsed;

export async function posterFonts() {
  if (parsed) return parsed;
  const out = {};
  for (const [key, query] of Object.entries(FACES)) {
    const file = `${dir}/${query.replace(/[^A-Za-z0-9]+/g, "-")}.ttf`; // named by face, so changing a face never reuses an old file
    let bytes;
    try {
      bytes = await Deno.readFile(file);
    } catch {
      // a plain UA makes Google serve one full TTF instead of subsetted woff2
      const css = await fetch(`https://fonts.googleapis.com/css2?family=${query}`, { headers: { "User-Agent": "curl/8" } });
      const url = css.ok ? (await css.text()).match(/url\((https:[^)]+)\)/)?.[1] : null;
      if (!url) throw new Error(`could not fetch the poster font "${key}" from Google Fonts; connect once so it can be cached`);
      bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      await Deno.mkdir(dir, { recursive: true });
      await Deno.writeFile(file, bytes);
    }
    out[key] = opentype.parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  }
  return (parsed = out);
}
