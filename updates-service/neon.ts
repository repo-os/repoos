import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  functions: { updates: { name: "RepoOS updates", source: "./functions/api.ts" } },
});
