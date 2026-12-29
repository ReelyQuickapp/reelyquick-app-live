import { issueAccessToken, lookupRecovery, publicAccessPayload, resolveRequestAccess, saveRecoveryCode } from "../lib/access.mjs";
import { envGet, json, readBearer, requireSessionSecret } from "../lib/runtime.mjs";
import { checkoutCustomerId, loadCheckoutSession, resolvePaidActiveCustomer } from "../lib/stripe-pro.mjs";
import { getAuthStore } from "../lib/store.mjs";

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

  const secretKey = envGet("STRIPE_SECRET_KEY");

  try {
    if (readBearer(req)) {
      const resolved = await resolveRequestAccess(req);
      if (resolved.error) return resolved.error;
      return json(publicAccessPayload(resolved.access, { sessionToken: readBearer(req) }));
    }

    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    if (sessionId) {
      if (!secretKey) return json({ error: "Stripe is not configured yet." }, 503);
      const loaded = await loadCheckoutSession(secretKey, sessionId);
      if (loaded.error) return json({ error: loaded.error }, loaded.status);
      const session = loaded.session || {};
      const customerId = checkoutCustomerId(session);
      const active = await resolvePaidActiveCustomer(secretKey, customerId);
      if (!active) return json({ active: false });

      const store = await getAuthStore();
      await store.setJSON(`claim/${sessionId}`, { customerId, claimedAt: Date.now() }, { onlyIfNew: true });
      const sessionToken = issueAccessToken({ kind: "pro", customerId, periodStart: active.periodStart });
      const recoveryCode = await saveRecoveryCode(customerId);
      const quota = await resolveRequestAccess(new Request("https://app.reelyquickapp.com", {
        headers: { authorization: `Bearer ${sessionToken}` },
      }));
      if (quota.error) return quota.error;
      return json(publicAccessPayload(quota.access, { sessionToken, recoveryCode }));
    }

    if (body.email || body.customerId) {
      return json({ error: "Email or customer ID is not enough to restore Pro." }, 401);
    }

    return json({ error: "Provide a checkout session or a signed-in session." }, 400);
  } catch {
    return json({ error: "Unable to verify Pro access." }, 502);
  }
};
