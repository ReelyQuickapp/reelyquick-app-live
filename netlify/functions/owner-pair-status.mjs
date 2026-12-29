import { issueAccessToken, publicAccessPayload, resolveRequestAccess } from "../lib/access.mjs";
import { pollPairing } from "../lib/owner.mjs";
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
  const result = await pollPairing(body.deviceSecret, body.code);
  if (result.status !== 200 || result.body.status !== "approved") {
    return json(result.body, result.status);
  }
  const sessionToken = issueAccessToken({ kind: "owner" });
  const resolved = await resolveRequestAccess(new Request("https://app.reelyquickapp.com", {
    headers: { authorization: `Bearer ${sessionToken}` },
  }));
  if (resolved.error) return resolved.error;
  return json(publicAccessPayload(resolved.access, { sessionToken, status: "approved" }));
};
