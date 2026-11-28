// deno run -A scripts/pen-test-card.js [out.svg]
// Writes the pen test card: plot it once per kind of pen on an offcut of the real
// stock, then set the pen width to the first row with paper between the twin lines.
import { posterFonts } from "../server/fonts.js";
import { penTestCard } from "../poster.js";

const out = Deno.args[0] || "output/pen-test-card.svg";
await Deno.writeTextFile(out, penTestCard(await posterFonts()).svg);
console.log(`wrote ${out}`);
