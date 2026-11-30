import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteStaticCopy } from "vite-plugin-static-copy";
import { nodePolyfills } from "vite-plugin-node-polyfills";
import { resolve } from "path";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // Several deps (notably @react-pdf/renderer → fontkit → brotli) assume
    // Node's `Buffer` and `process` globals exist. In a browser/extension
    // context they don't, which is why the SW/popup logs "Buffer is not
    // defined" when the PDF generator initialises. This plugin ships the
    // standard browser polyfills so those libs run unchanged.
    nodePolyfills({
      globals: { Buffer: true, process: true, global: true },
      protocolImports: true,
    }),
    viteStaticCopy({
      targets: [
        { src: "src/chrome-extension/manifest.json", dest: "." },
        { src: "src/chrome-extension/logo.png", dest: "." },
        { src: "src/chrome-extension/contentcss.css", dest: "." },
      ],
    }),
  ],
  server: {
    open: "/popup-local.html",
  },
  build: {
    rollupOptions: {
      input: {
        popup: resolve(__dirname, "popup.html"),
        background: resolve(__dirname, "src/chrome-extension/background.ts"),
        content: resolve(__dirname, "src/chrome-extension/content.js"),
        "website-bridge": resolve(
          __dirname,
          "src/chrome-extension/website-bridge.ts"
        ),
      },
      output: {
        entryFileNames: "[name].js",
      },
    },
  },
});
