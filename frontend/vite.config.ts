import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import wasm from "vite-plugin-wasm";

const shim = (name: string) =>
  fileURLToPath(
    new URL(`./node_modules/vite-plugin-node-polyfills/shims/${name}`, import.meta.url),
  );

// Koios Preprod rejects browser CORS preflight OPTIONS on POST endpoints like
// /address_info, so Vite dev & preview servers proxy same-origin /koios-api.
const koiosProxy = {
  "/koios-api": {
    target: "https://preprod.koios.rest/api/v1",
    changeOrigin: true,
    secure: true,
    rewrite: (path: string) => path.replace(/^\/koios-api/, ""),
    configure: (proxy: {
      on: (
        event: "proxyReq",
        cb: (proxyReq: {
          getHeader: (name: string) => string | string[] | number | undefined;
          removeHeader: (name: string) => void;
        }) => void,
      ) => void;
    }) => {
      proxy.on("proxyReq", (proxyReq) => {
        const auth = String(proxyReq.getHeader("authorization") ?? "");
        // MeshJS KoiosProvider(baseUrl) sets "Bearer undefined" when token is omitted.
        if (!auth || auth === "Bearer" || auth === "Bearer undefined" || auth.trim() === "Bearer") {
          proxyReq.removeHeader("authorization");
        }
      });
    },
  },
};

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
    proxy: koiosProxy,
  },
  preview: {
    proxy: koiosProxy,
  },
  build: {
    target: "esnext",
    commonjsOptions: {
      strictRequires: true,
    },
  },
  optimizeDeps: {
    exclude: ["@meshsdk/core", "@meshsdk/core-cst"],
  },
});
