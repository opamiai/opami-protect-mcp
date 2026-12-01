import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  target: "node22",
  platform: "node",
  splitting: false,
  dts: true,
  sourcemap: false,
  clean: true,
  // src/index.ts starts with a shebang; tsup keeps it and marks the file executable.
});
