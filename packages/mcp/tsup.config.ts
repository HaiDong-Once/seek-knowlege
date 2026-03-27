import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/server.ts"],
  format: ["esm"],
  clean: true,
  sourcemap: true,
  target: "node18",
  banner: { js: "#!/usr/bin/env node" },
  // Inline workspace packages + pure-JS deps into a single bundle
  noExternal: ["@knowledge/core", "@modelcontextprotocol/sdk", "zod"],
  // Native / heavy modules stay external — installed alongside at runtime
  external: [
    "better-sqlite3",
    "sqlite-vec",
    "@xenova/transformers",
    "pdf-parse",
    "onnxruntime-node",
    "onnxruntime-web",
    "sharp",
  ],
  splitting: false,
});
