import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  functions: {
    updates: {
      name: "RepoOS updates",
      source: "./functions/api.ts",
      env: {
        LANDING_ORIGIN: { value: process.env.LANDING_ORIGIN, required: true },
        PUBLIC_CONFIRMATION_ORIGIN: {
          value: process.env.PUBLIC_CONFIRMATION_ORIGIN,
          required: true,
        },
        RESEND_API_KEY: { value: process.env.RESEND_API_KEY, required: true },
        RESEND_AUDIENCE_ID: { value: process.env.RESEND_AUDIENCE_ID, required: true },
        RESEND_WEBHOOK_SECRET: { value: process.env.RESEND_WEBHOOK_SECRET, required: true },
        RESEND_FROM: { value: process.env.RESEND_FROM, required: true },
      },
    },
  },
});
