import { currentOwnerPeriod, issueAccessToken, lookupRecovery, matchesReviewAccessCode, publicAccessPayload, resolveRequestAccess } from "../lib/access.mjs";
import { envGet, json, requireSessionSecret } from "../lib/runtime.mjs";
import { resolvePaidActiveCustomer } from "../lib/stripe-pro.mjs";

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

  if (body.email || body.customerId) {
    return json({ error: "Email or customer ID is not enough to restore Pro." }, 401);
  }

  if (matchesReviewAccessCode(body.recoveryCode)) {
    const sessionToken = issueAccessToken({ kind: "review", periodStart: currentOwnerPeriod() });
    const resolved = await resolveRequestAccess(new Request("https://app.reelyquickapp.com", {
      headers: { authorization: `Bearer ${sessionToken}` },
    }));
    if (resolved.error) return resolved.error;
    return json(publicAccessPayload(resolved.access, { sessionToken }));
  }

  const record = await lookupRecovery(body.recoveryCode);
  if (!record?.customerId) return json({ error: "That recovery code is not valid." }, 401);

  const secretKey = envGet("STRIPE_SECRET_KEY");
  if (!secretKey) return json({ error: "Stripe is not configured yet." }, 503);
  const active = await resolvePaidActiveCustomer(secretKey, record.customerId);
  if (!active) return json({ active: false, error: "No active Pro subscription found." }, 403);

  const sessionToken = issueAccessToken({ kind: "pro", customerId: active.customerId, periodStart: active.periodStart });
  const resolved = await resolveRequestAccess(new Request("https://app.reelyquickapp.com", {
    headers: { authorization: `Bearer ${sessionToken}` },
  }));
  if (resolved.error) return resolved.error;
  return json(publicAccessPayload(resolved.access, { sessionToken }));
};
