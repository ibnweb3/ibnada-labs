import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

const shim = (name: string) =>
  fileURLToPath(
    new URL(`./node_modules/vite-plugin-node-polyfills/shims/${name}`, import.meta.url),
  );

export default defineConfig({
  plugins: [
    react(),
    wasm(),
    nodePolyfills({
      globals: {
        Buffer: true,
        global: true,
        process: true,
      },
    }),
  ],
  resolve: {
    dedupe: ["@meshsdk/core"],
    alias: {
      "@contracts-library/meshjs": fileURLToPath(
        new URL("../off-chain/node_modules/@contracts-library/meshjs/dist/index.js", import.meta.url),
      ),
      "vite-plugin-node-polyfills/shims/buffer": shim("buffer"),
      "vite-plugin-node-polyfills/shims/global": shim("global"),
      "vite-plugin-node-polyfills/shims/process": shim("process"),
    },
  },
  server: {
    fs: {
      allow: [".."],
    },
  },
  build: {
    target: "esnext",
  },
  optimizeDeps: {
    exclude: ["@meshsdk/core", "@meshsdk/core-cst"],
  },
});
