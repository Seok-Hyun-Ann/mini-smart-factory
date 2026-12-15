import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

const project = (p) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // absolute, so the config works from any working directory
  root: project('./web'),
  base: './',
  server: {
    // web/ imports plc/plc-bridge.js and build/wasm/plc.mjs from the project root
    fs: { allow: [project('.')] },
  },
  build: {
    outDir: project('./dist'),
    emptyOutDir: true,
  },
});
