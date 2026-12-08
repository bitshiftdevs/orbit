// Daily cleanup: replaces the Vercel cron. Calls the app's cleanup endpoint.
import type { Config } from "@netlify/functions";

export default async () => {
  const base = process.env.URL;
  if (!base) return;
  const secret = process.env.CRON_SECRET;
  const res = await fetch(`${base}/api/cron/cleanup`, {
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });
  console.log(`[cron] cleanup ${res.status}`);
};

export const config: Config = { schedule: "0 3 * * *" };
