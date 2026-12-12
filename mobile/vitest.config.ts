import { defineConfig } from "vitest/config";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  test: {
    environment: "jsdom",
    include: ["mobile/tests/**/*.test.ts"],
    exclude: ["mobile/tests/browser-*.test.ts"],
  },
});
