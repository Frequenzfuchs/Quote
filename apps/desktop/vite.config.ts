import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// Port 1420 is fixed because tauri.conf.json points devUrl there.
// `vite build --mode preview` creates one self-contained index.html for browser previews.
export default defineConfig(({ mode }) => ({
  plugins: mode === "preview" ? [react(), viteSingleFile()] : [react()],
  base: "./",
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  envPrefix: ["VITE_", "TAURI_ENV_"],
  build: { target: "es2021", chunkSizeWarningLimit: 2000, outDir: mode === "preview" ? "dist-preview" : "dist" },
}));
