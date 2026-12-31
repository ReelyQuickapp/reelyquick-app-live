import { hashPurchaseToken, invalidatePlayCache, PLAY_PACKAGE_NAME, verifyPubSubJwt } from "../lib/play-billing.mjs";
import { envGet, json, readBearer } from "../lib/runtime.mjs";

const INVALIDATE_TYPES = new Set([2, 3, 5, 10, 12, 13]);

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

  const audience = envGet("GOOGLE_PLAY_RTDN_AUDIENCE") || "";
  if (audience) {
    const token = readBearer(req);
    const ok = await verifyPubSubJwt(token, audience);
    if (!ok) return json({ error: "Invalid Pub/Sub token." }, 401);
  }

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  try {
    const encoded = body?.message?.data;
    if (!encoded || typeof encoded !== "string") return json({ ok: true });
    const decoded = JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
    if (decoded?.packageName && decoded.packageName !== PLAY_PACKAGE_NAME) return json({ ok: true });
    const note = decoded?.subscriptionNotification;
    const purchaseToken = typeof note?.purchaseToken === "string" ? note.purchaseToken : "";
    const type = Number(note?.notificationType || 0);
    if (purchaseToken && (INVALIDATE_TYPES.has(type) || type > 0)) {
      await invalidatePlayCache(hashPurchaseToken(purchaseToken));
    }
    return json({ ok: true });
  } catch {
    return json({ ok: true });
  }
};
