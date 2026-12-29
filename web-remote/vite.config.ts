/// <reference types="vitest/config" />
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      manifest: false, // public/manifest.json is the single source of truth
      includeAssets: ["icons/*.png", "manifest.json"],
      workbox: {
        // The page itself is not precached: it is fetched fresh every time (cached copy only when
        // offline), so a new release shows at once. A precached page first showed the previous
        // release and only switched once the new service worker took over.
        globPatterns: ["**/*.{js,css,png,svg,json,woff2}"],
        globIgnores: ["page.*", "fonts/**", "site/**"], // the website's own
        navigateFallback: null,
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
        runtimeCaching: [
          {
            // the app's own pages only: never realtime traffic, the daemon API or the legal pages
            urlPattern: ({ request, url }) =>
              request.mode === "navigate" && !/^\/(api|events|ws)\b/.test(url.pathname) && !/^\/(privacy|terms|licenses|get|support)\.html$/.test(url.pathname),
            handler: "NetworkFirst",
            options: { cacheName: "pages", networkTimeoutSeconds: 4, expiration: { maxEntries: 4 } },
          },
        ],
      },
    }),
  ],
  build: { target: "es2022", sourcemap: false },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/__tests__/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
