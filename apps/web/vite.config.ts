import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tsconfigPaths from "vite-tsconfig-paths";
import { TanStackRouterVite } from "@tanstack/router-plugin/vite";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [
    TanStackRouterVite({ target: "react", autoCodeSplitting: true }),
    react(),
    tailwindcss(),
    tsconfigPaths(),
  ],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // Libraries the first screen needs. They change far less often than the app, so after
            // a release people download only the app's own code again.
            { name: "vendor", test: /[\\/]node_modules[\\/]/, tags: ["$initial"], priority: 2 },
            // Otherwise every icon that two screens share becomes a file, and a request, of its own.
            { name: "icons", test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 1 },
            // Same for the small pieces most screens use: buttons, tables, dialogs, helpers.
            { name: "shared", test: /[\\/](src|node_modules)[\\/]/, minShareCount: 12, priority: 0 },
          ],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
