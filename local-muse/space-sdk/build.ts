import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

export async function buildClient() {
  const rootDir = process.cwd();
  const entry = resolve(rootDir, "client/index.html");
  const outdir = resolve(rootDir, "client/dist");

  if (existsSync(outdir)) {
    rmSync(outdir, { recursive: true, force: true });
  }
  mkdirSync(outdir, { recursive: true });

  const tailwindMod = await import("bun-plugin-tailwind").catch(() => null);
  const plugins = tailwindMod?.default ? [tailwindMod.default] : [];

  const result = await Bun.build({
    entrypoints: [entry],
    outdir,
    target: "browser",
    minify: process.env.NODE_ENV === "production",
    sourcemap: "linked",
    plugins,
    define: {
      "process.env.NODE_ENV": JSON.stringify(
        process.env.NODE_ENV || "production",
      ),
    },
  });

  if (!result.success) {
    for (const log of result.logs) {
      console.error(log);
    }
    throw new Error("Client build failed");
  }

  console.log(
    `[space-sdk/build] Built ${result.outputs.length} files into ${outdir}`,
  );
}
