import { issueAccessToken, publicAccessPayload, resolveRequestAccess, saveRecoveryCode } from "../lib/access.mjs";
import { isValidPurchaseToken, planFromSku, playConfigured, resolvePlaySubscription } from "../lib/play-billing.mjs";
import { json, requireSessionSecret } from "../lib/runtime.mjs";

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requireSessionSecret()) return json({ error: "Session signing is not configured." }, 503);
  if (!playConfigured()) return json({ error: "Play billing not configured" }, 503);

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const purchaseToken = typeof body.purchaseToken === "string" ? body.purchaseToken.trim() : "";
  const sku = typeof body.sku === "string" ? body.sku.trim() : "";
  if (!isValidPurchaseToken(purchaseToken)) return json({ error: "Invalid purchase token." }, 400);
  if (!planFromSku(sku)) return json({ error: "Unknown Google Play product." }, 400);

  try {
    const resolvedPlay = await resolvePlaySubscription(purchaseToken, { sku, skipCache: true });
    if (resolvedPlay.error) return json({ error: resolvedPlay.error }, resolvedPlay.status || 502);
    const active = resolvedPlay.active;
    const sessionToken = issueAccessToken({
      kind: "play",
      customerId: active.tokenHash,
      periodStart: active.periodStart,
    });
    const recoveryCode = await saveRecoveryCode(`play:${active.tokenHash}`, {
      kind: "play",
      purchaseTokenHash: active.tokenHash,
      sku: active.sku,
    });
    const quota = await resolveRequestAccess(new Request("https://app.reelyquickapp.com", {
      headers: { authorization: `Bearer ${sessionToken}` },
    }));
    if (quota.error) return quota.error;
    return json(publicAccessPayload(quota.access, { sessionToken, recoveryCode, sku: active.sku }));
  } catch {
    return json({ error: "Unable to verify Google Play purchase." }, 502);
  }
};
