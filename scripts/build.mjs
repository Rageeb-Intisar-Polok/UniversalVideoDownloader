import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";

await mkdir("dist", { recursive: true });

await build({
    entryPoints: {
        "content": "src/content/index.ts",
        "background": "src/background/index.ts",
        "popup": "src/popup/index.ts"
    },
    outdir: "dist",
    bundle: true,
    platform: "browser",
    target: "chrome120",
    format: "iife",
    sourcemap: true
});

await copyFile("public/manifest.json", "dist/manifest.json");
await copyFile("public/popup.html", "dist/popup.html");
await copyFile("public/popup.css", "dist/popup.css");

console.log("UVD extension built successfully.");