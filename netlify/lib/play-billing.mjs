import { createPublicKey, createSign, createVerify } from "node:crypto";
import { envGet, sha256 } from "./runtime.mjs";
import { getAuthStore, readJSON } from "./store.mjs";

export const PLAY_PACKAGE_NAME = "com.reelyquickapp.app";
export const PLAY_BILLING_METHOD = "https://play.google.com/billing";
export const PLAY_SKUS = Object.freeze({
  starter: "reelyquick_starter_monthly",
  plus: "reelyquick_plus_monthly",
});
export const PLAY_BASE_PLAN_ID = "monthly";

const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const PLAY_CACHE_TTL_MS = 5 * 60 * 1000;
const ENTITLED_STATES = new Set([
  "SUBSCRIPTION_STATE_ACTIVE",
  "SUBSCRIPTION_STATE_IN_GRACE_PERIOD",
  "SUBSCRIPTION_STATE_CANCELED",
]);

let googleTokenCache = { email: "", token: "", exp: 0 };
let googleCertCache = { keys: null, exp: 0 };

export function playSkuMap() {
  return {
    [PLAY_SKUS.starter]: { plan: "starter", aiLimit: 10, sku: PLAY_SKUS.starter },
    [PLAY_SKUS.plus]: { plan: "plus", aiLimit: 20, sku: PLAY_SKUS.plus },
  };
}

export function planFromSku(sku) {
  if (typeof sku !== "string") return null;
  return playSkuMap()[sku.trim()] || null;
}

export function hashPurchaseToken(purchaseToken) {
  return sha256(String(purchaseToken || ""));
}

export function playQuotaOwnerId(purchaseTokenHash) {
  return `play/${purchaseTokenHash}`;
}

export function playConfigured() {
  return !!parseServiceAccount(envGet("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"));
}

export function parseServiceAccount(raw) {
  if (!raw || typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    if (!parsed.client_email || !parsed.private_key) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isValidPurchaseToken(value) {
  return typeof value === "string" && value.length >= 8 && value.length <= 4096 && !/\s/.test(value);
}

function fetchImpl() {
  return globalThis.__RQ_FETCH || fetch;
}

function b64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signServiceAccountJwt(account) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlJson({ alg: "RS256", typ: "JWT" });
  const claim = b64urlJson({
    iss: account.client_email,
    scope: PLAY_SCOPE,
    aud: account.token_uri || "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  });
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(account.private_key, "base64url");
  return `${header}.${claim}.${signature}`;
}

export async function getGoogleAccessToken() {
  const account = parseServiceAccount(envGet("GOOGLE_PLAY_SERVICE_ACCOUNT_JSON"));
  if (!account) return { error: "Play billing not configured", status: 503 };
  if (
    googleTokenCache.token &&
    googleTokenCache.email === account.client_email &&
    Date.now() < googleTokenCache.exp
  ) {
    return { token: googleTokenCache.token };
  }

  const assertion = signServiceAccountJwt(account);
  const body = new URLSearchParams();
  body.set("grant_type", "urn:ietf:params:oauth:grant-type:jwt-bearer");
  body.set("assertion", assertion);

  try {
    const res = await fetchImpl()(account.token_uri || "https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      return { error: "Unable to authenticate with Google Play.", status: 502 };
    }
    const expiresIn = Number(data.expires_in || 3600);
    googleTokenCache = {
      email: account.client_email,
      token: data.access_token,
      exp: Date.now() + Math.max(30, expiresIn - 60) * 1000,
    };
    return { token: data.access_token };
  } catch {
    return { error: "Unable to authenticate with Google Play.", status: 502 };
  }
}

export async function playApi(path, { method = "GET", body } = {}) {
  const auth = await getGoogleAccessToken();
  if (auth.error) return auth;
  try {
    const res = await fetchImpl()(`https://androidpublisher.googleapis.com/androidpublisher/v3/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${auth.token}`,
        Accept: "application/json",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { error: "Unable to reach Google Play.", status: 502 };
  }
}

export async function getSubscriptionV2(purchaseToken) {
  return playApi(
    `applications/${encodeURIComponent(PLAY_PACKAGE_NAME)}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`,
  );
}

export async function acknowledgeSubscription(sku, purchaseToken) {
  return playApi(
    `applications/${encodeURIComponent(PLAY_PACKAGE_NAME)}/purchases/subscriptions/${encodeURIComponent(sku)}/tokens/${encodeURIComponent(purchaseToken)}:acknowledge`,
    { method: "POST", body: {} },
  );
}

export function basePlanIdFromItem(item) {
  const value = item?.offerDetails?.basePlanId;
  return typeof value === "string" ? value.trim() : "";
}

export function itemMatchesConfiguredPlan(item) {
  if (!item?.productId || !planFromSku(item.productId)) return false;
  const basePlanId = basePlanIdFromItem(item);
  return !basePlanId || basePlanId === PLAY_BASE_PLAN_ID;
}

export function productIdFromPurchase(purchase) {
  const items = Array.isArray(purchase?.lineItems) ? purchase.lineItems : [];
  for (const item of items) {
    if (itemMatchesConfiguredPlan(item)) return item.productId;
  }
  return items[0]?.productId || "";
}

export function expiryFromPurchase(purchase) {
  const items = Array.isArray(purchase?.lineItems) ? purchase.lineItems : [];
  let latest = 0;
  for (const item of items) {
    const ms = Date.parse(item?.expiryTime || "");
    if (Number.isFinite(ms) && ms > latest) latest = ms;
  }
  return latest;
}

export function isEntitledPurchase(purchase) {
  if (!purchase || typeof purchase !== "object") return false;
  if (!ENTITLED_STATES.has(purchase.subscriptionState)) return false;
  const expiry = expiryFromPurchase(purchase);
  if (expiry && expiry <= Date.now()) return false;
  const items = Array.isArray(purchase?.lineItems) ? purchase.lineItems : [];
  return items.some((item) => itemMatchesConfiguredPlan(item));
}

export function summarizePurchase(purchase, purchaseToken) {
  const sku = productIdFromPurchase(purchase);
  const plan = planFromSku(sku);
  if (!plan) return null;
  const expiryMs = expiryFromPurchase(purchase);
  const periodStart = expiryMs ? Math.floor(expiryMs / 1000) : 0;
  const tokenHash = hashPurchaseToken(purchaseToken);
  return {
    purchaseToken,
    tokenHash,
    sku,
    plan: plan.plan,
    aiLimit: plan.aiLimit,
    periodStart,
    currentPeriodEnd: periodStart || null,
    subscriptionState: purchase.subscriptionState || "",
    acknowledgementState: purchase.acknowledgementState || "",
    ownerId: playQuotaOwnerId(tokenHash),
  };
}

export async function savePlayPurchase(summary) {
  const store = await getAuthStore();
  await store.setJSON(`play-purchase/${summary.tokenHash}`, {
    purchaseToken: summary.purchaseToken,
    sku: summary.sku,
    createdAt: Date.now(),
  });
}

export async function loadPlayPurchase(tokenHash) {
  if (!tokenHash) return null;
  const store = await getAuthStore();
  const entry = await readJSON(store, `play-purchase/${tokenHash}`);
  return entry?.data || null;
}

export async function readPlayCache(tokenHash) {
  const store = await getAuthStore();
  const entry = await readJSON(store, `play-cache/${tokenHash}`);
  const data = entry?.data;
  if (!data || !data.cachedAt) return null;
  if (Date.now() - Number(data.cachedAt) > PLAY_CACHE_TTL_MS) return null;
  return data;
}

export async function writePlayCache(tokenHash, summary) {
  const store = await getAuthStore();
  await store.setJSON(`play-cache/${tokenHash}`, {
    active: true,
    plan: summary.plan,
    aiLimit: summary.aiLimit,
    periodStart: summary.periodStart,
    currentPeriodEnd: summary.currentPeriodEnd,
    sku: summary.sku,
    cachedAt: Date.now(),
  });
}

export async function invalidatePlayCache(purchaseTokenOrHash) {
  const tokenHash = String(purchaseTokenOrHash || "").length === 64
    ? purchaseTokenOrHash
    : hashPurchaseToken(purchaseTokenOrHash);
  if (!tokenHash) return;
  const store = await getAuthStore();
  await store.delete(`play-cache/${tokenHash}`);
}

export async function resolvePlaySubscription(purchaseToken, { sku, skipCache = false } = {}) {
  if (!playConfigured()) return { error: "Play billing not configured", status: 503 };
  if (!isValidPurchaseToken(purchaseToken)) return { error: "Invalid purchase token.", status: 400 };

  const tokenHash = hashPurchaseToken(purchaseToken);
  if (!skipCache) {
    const cached = await readPlayCache(tokenHash);
    if (cached?.active) {
      return {
        active: {
          ...cached,
          purchaseToken,
          tokenHash,
          ownerId: playQuotaOwnerId(tokenHash),
        },
      };
    }
  }

  const loaded = await getSubscriptionV2(purchaseToken);
  if (loaded.error) return loaded;
  if (!loaded.ok) {
    const status = loaded.status === 404 || loaded.status === 410 ? 403 : loaded.status >= 400 ? loaded.status : 502;
    return { error: loaded.data?.error?.message || "Unable to verify Google Play purchase.", status };
  }

  const purchase = loaded.data || {};
  const productId = productIdFromPurchase(purchase);
  if (sku && productId && sku !== productId) {
    return { error: "Purchase does not match the selected plan.", status: 400 };
  }
  if (!isEntitledPurchase(purchase)) {
    await invalidatePlayCache(tokenHash);
    return { error: "No active Pro subscription found.", status: 403 };
  }

  const summary = summarizePurchase(purchase, purchaseToken);
  if (!summary) return { error: "Unknown Google Play product.", status: 400 };

  if (purchase.acknowledgementState !== "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED") {
    const ack = await acknowledgeSubscription(summary.sku, purchaseToken);
    if (ack.error) return ack;
    if (!ack.ok && ack.status !== 400) {
      return { error: "Unable to acknowledge Google Play purchase.", status: ack.status >= 400 ? ack.status : 502 };
    }
  }

  await savePlayPurchase(summary);
  await writePlayCache(tokenHash, summary);
  return { active: summary };
}

function decodeJwtPart(part) {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

async function loadGoogleCerts() {
  if (googleCertCache.keys && Date.now() < googleCertCache.exp) return googleCertCache.keys;
  const res = await fetchImpl()("https://www.googleapis.com/oauth2/v3/certs");
  const data = await res.json().catch(() => ({}));
  const keys = Array.isArray(data.keys) ? data.keys : [];
  googleCertCache = { keys, exp: Date.now() + 60 * 60 * 1000 };
  return keys;
}

export async function verifyPubSubJwt(token, audience) {
  if (!token || !audience) return false;
  const parts = String(token).split(".");
  if (parts.length !== 3) return false;
  try {
    const header = decodeJwtPart(parts[0]);
    const payload = decodeJwtPart(parts[1]);
    if (header.alg !== "RS256" || !header.kid) return false;
    const iss = payload.iss;
    if (iss !== "accounts.google.com" && iss !== "https://accounts.google.com") return false;
    if (payload.aud !== audience) return false;
    if (!payload.exp || Date.now() / 1000 > Number(payload.exp) + 60) return false;
    const keys = await loadGoogleCerts();
    const jwk = keys.find((key) => key.kid === header.kid);
    if (!jwk) return false;
    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${parts[0]}.${parts[1]}`);
    return verifier.verify(createPublicKey({ key: jwk, format: "jwk" }), parts[2], "base64url");
  } catch {
    return false;
  }
}

export function resetPlayRuntimeCache() {
  googleTokenCache = { email: "", token: "", exp: 0 };
  googleCertCache = { keys: null, exp: 0 };
}
