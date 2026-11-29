import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// En GitHub Pages la web vive en /<repo>/; en local, en /.
// Dos páginas: la web principal (index.html) y el juego de batallas (battle.html).
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [react()],
  define: { "process.env": {} },
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        battle: resolve(__dirname, "battle.html"),
      },
    },
  },
});
