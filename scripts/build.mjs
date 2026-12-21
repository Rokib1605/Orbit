import { build } from "esbuild";
import { mkdir, writeFile, readFile } from "node:fs/promises";
const result = await build({
  entryPoints: ["apps/web/src/main.tsx"],
  bundle: true,
  write: false,
  outdir: "dist",
  minify: true,
  legalComments: "inline",
  loader: { ".woff2": "dataurl" },
});
const source = (ext) =>
  result.outputFiles.find((f) => f.path.endsWith(ext)).text;
const license = await readFile(
  "node_modules/@fontsource-variable/dm-sans/LICENSE",
  "utf8",
);
const space = await readFile(
  "node_modules/@fontsource-variable/space-grotesk/LICENSE",
  "utf8",
);
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,interactive-widget=resizes-content"><title>ORBIT · Chats</title><style>' +
  source(".css") +
  '</style></head><body><div id="root"></div><script>' +
  source(".js").replace(/<\/script/gi, "<\\/script") +
  "</script><!--" +
  license.replaceAll("--", "—") +
  space.replaceAll("--", "—") +
  "--></body></html>";
await mkdir("dist", { recursive: true });
await writeFile("dist/ORBIT.html", html);
await build({
  entryPoints: ["apps/web/src/identity/index.tsx"],
  bundle: true,
  outfile: "dist/identity.js",
  minify: true,
  legalComments: "inline",
  loader: { ".woff2": "dataurl" },
});
await writeFile("dist/OFL.txt", license + "\n" + space);
