import { startPairing } from "../lib/owner.mjs";
import { json, requireSessionSecret } from "../lib/runtime.mjs";

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requireSessionSecret()) return json({ error: "Session signing is not configured." }, 503);
  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }
  try {
    const result = await startPairing(body.deviceSecret);
    return json(result.body, result.status);
  } catch {
    return json({ error: "Unable to start owner sign-in." }, 503);
  }
};
