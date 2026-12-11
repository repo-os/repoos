import { attachDatabasePool } from "@neon/functions";
import { Pool } from "pg";
import { createService } from "./service.js";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}
const pool = new Pool({ connectionString: required("DATABASE_URL"), max: 5 });
attachDatabasePool(pool);
export default createService(pool, {
  landingOrigin: required("LANDING_ORIGIN"),
  confirmationOrigin: required("PUBLIC_CONFIRMATION_ORIGIN"),
  resendKey: required("RESEND_API_KEY"),
  audienceId: required("RESEND_AUDIENCE_ID"),
  webhookSecret: required("RESEND_WEBHOOK_SECRET"),
  from: required("RESEND_FROM"),
});
