import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Served by the Express app under /app/. `npm run web:dev` proxies the API to the local server.
export default defineConfig({
  base: "/app/",
  plugins: [react()],
  build: { outDir: "dist", emptyOutDir: true, sourcemap: false },
  server: { port: 5173, proxy: { "/api": `http://localhost:${process.env.PORT || 4001}` } },
});
