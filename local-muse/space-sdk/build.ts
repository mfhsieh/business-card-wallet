import { existsSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

export async function buildClient() {
  const rootDir = resolve(import.meta.dir, "../..");
  const entry = resolve(rootDir, "client/index.html");
  const outdir = resolve(rootDir, "client/dist");

  if (existsSync(outdir)) {
    rmSync(outdir, { recursive: true, force: true });
  }
  mkdirSync(outdir, { recursive: true });

  const tailwindMod = await import("bun-plugin-tailwind").catch((err) => {
    console.warn("[space-sdk/build] 無法載入 bun-plugin-tailwind，樣式可能不完整：", err);
    return null;
  });
  const plugins = tailwindMod?.default ? [tailwindMod.default] : [];
  const nodeEnv = process.env.NODE_ENV || "production";

  const result = await Bun.build({
    entrypoints: [entry],
    outdir,
    target: "browser",
    minify: nodeEnv === "production",
    sourcemap: "linked",
    plugins,
    define: {
      "process.env.NODE_ENV": JSON.stringify(nodeEnv),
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
