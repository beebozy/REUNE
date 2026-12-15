import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

// `fiber-lsp-sdk` loads its WASM with `new URL('./wasm/...wasm', import.meta.url)`
// and uses top-level await. It also has a Node-only `node:fs/promises` branch
// guarded by `import.meta.url.protocol === 'file:'`, which never runs in the
// browser. We:
//   - exclude the SDK from esbuild pre-bundling so Vite handles the `new URL`
//     asset reference itself;
//   - target ES2022 so top-level await is preserved;
//   - alias the Node-only branch to a throwing stub so bundlers do not fail.
export default defineConfig({
  plugins: [react()],
  esbuild: { target: "es2022" },
  optimizeDeps: {
    exclude: ["fiber-lsp-sdk"],
    esbuildOptions: { target: "es2022" },
  },
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        lsp: fileURLToPath(new URL("./lsp.html", import.meta.url)),
      },
    },
  },
  resolve: {
    alias: {
      "node:fs/promises": fileURLToPath(
        new URL("./src/stubs/node-fs-promises.ts", import.meta.url),
      ),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    // The browser calls same-origin `/api/...`; forward to the Fastify API. The
    // LSP has no CORS, so this keeps the tenant token and LSP URL server-side.
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
    // Same `/api` proxy for the built preview, exposed through a temporary
    // HTTPS tunnel for testers (Cloudflare quick tunnel / localhost.run).
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8787",
        changeOrigin: false,
      },
    },
    allowedHosts: [
      ".trycloudflare.com",
      ".lhr.life",
      ".localhost.run",
      ".ngrok-free.app",
      ".pinggy.net",
      ".pinggy-free.link",
    ],
  },
});
