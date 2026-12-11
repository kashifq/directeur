// Compile every p/<code>/*.yaml to the DP1 .txt the Edge reads, and write the JSON Schema.
// usage: node tools/build.mjs
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { compileYaml, jsonSchema } from "../engine/source.js";

writeFileSync("spec/directeur.schema.json", JSON.stringify(jsonSchema(), null, 2) + "\n");
let failed = false;
for (const code of readdirSync("p")) {
  for (const f of readdirSync(`p/${code}`).filter((f) => f.endsWith(".yaml"))) {
    const src = `p/${code}/${f}`, out = src.replace(/\.yaml$/, ".txt");
    const { text, errors } = compileYaml(readFileSync(src, "utf8"));
    if (errors.length) { failed = true; console.error(`✗ ${src}\n  ${errors.join("\n  ")}`); continue; }
    const changed = !existsSync(out) || readFileSync(out, "utf8") !== text;
    writeFileSync(out, text);
    console.log(`${changed ? "✓" : "·"} ${src} -> ${out} (${text.length} bytes)`);
  }
}
process.exit(failed ? 1 : 0);
