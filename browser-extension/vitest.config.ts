import { defineConfig } from "vitest/config";

export default defineConfig({
  define: {
    __RELAY_URL__: JSON.stringify("ws://relay.test/prod"),
    __APP_URL__: JSON.stringify("https://armrest-app.pages.dev"),
    __CRASH_DSN__: JSON.stringify(""),
    __VERSION__: JSON.stringify("0.8.0"),
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["tests/setup.ts"],
    include: ["tests/**/*.test.{ts,tsx}"],
  },
});
