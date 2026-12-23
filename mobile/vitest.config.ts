import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  define: {
    __HUB_BUILD_TIME__: JSON.stringify("2026-12-23T00:00:00.000Z"),
    __HUB_BUILD_COMMIT__: JSON.stringify("test-build"),
  },
  test: {
    environment: "jsdom",
    include: ["mobile/tests/**/*.test.ts"],
    exclude: ["mobile/tests/browser-*.test.ts"],
  },
});
