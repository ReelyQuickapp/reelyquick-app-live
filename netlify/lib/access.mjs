import { readQuota } from "./quota.mjs";
import { getAuthStore, readJSON } from "./store.mjs";
import { envGet, json, readBearer, requireSessionSecret, sha256, signSession, verifySessionToken } from "./runtime.mjs";
import { resolvePaidActiveCustomer } from "./stripe-pro.mjs";
import { loadPlayPurchase, playConfigured, resolvePlaySubscription } from "./play-billing.mjs";

const PRO_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const OWNER_TTL_MS = 180 * 24 * 60 * 60 * 1000;

export function issueAccessToken({ kind, customerId, periodStart }) {
  const secret = requireSessionSecret();
  if (!secret) return null;
  const now = Date.now();
  return signSession({
    k: kind,
    id: kind === "owner" ? "owner" : customerId,
    p: periodStart || 0,
    iat: now,
    exp: now + (kind === "owner" ? OWNER_TTL_MS : PRO_TTL_MS),
  }, secret);
}

export async function ownerRevoked(iat) {
  const store = await getAuthStore();
  const entry = await readJSON(store, "owner-revoke-epoch");
  const raw = entry?.data;
  const epoch = Number(typeof raw === "object" && raw ? raw.epoch : raw || 0);
  return epoch > 0 && Number(iat || 0) < epoch;
}

export async function resolveRequestAccess(req) {
  if (!requireSessionSecret()) {
    return { error: json({ error: "Session signing is not configured." }, 503) };
  }
  const token = readBearer(req);
  const payload = verifySessionToken(token);
  if (!payload) return { error: json({ error: "Sign in with your recovery code or complete checkout on this device." }, 401) };

  if (payload.k === "owner") {
    if (await ownerRevoked(payload.iat)) {
      return { error: json({ error: "Owner access was revoked. Pair this device again." }, 401) };
    }
    const quota = await readQuota("owner", currentOwnerPeriod(), 20);
    return {
      access: {
        kind: "owner",
        ownerId: "owner",
        plan: "plus",
        aiLimit: 20,
        periodStart: currentOwnerPeriod(),
        ...quota,
      },
    };
  }

  if (payload.k === "play" && payload.id) {
    if (!playConfigured()) return { error: json({ error: "Play billing not configured" }, 503) };
    const stored = await loadPlayPurchase(payload.id);
    if (!stored?.purchaseToken) return { error: json({ error: "No active Pro subscription found." }, 403) };
    const play = await resolvePlaySubscription(stored.purchaseToken, { sku: stored.sku });
    if (play.error) return { error: json({ error: play.error }, play.status || 502) };
    const active = play.active;
    const quota = await readQuota(active.ownerId, active.periodStart, active.aiLimit);
    return {
      access: {
        kind: "play",
        ownerId: active.ownerId,
        customerId: active.tokenHash,
        plan: active.plan,
        aiLimit: active.aiLimit,
        periodStart: active.periodStart,
        currentPeriodEnd: active.currentPeriodEnd,
        sku: active.sku,
        ...quota,
      },
    };
  }

  if (payload.k !== "pro" || !payload.id) {
    return { error: json({ error: "Invalid session." }, 401) };
  }
  const secretKey = envGet("STRIPE_SECRET_KEY");
  if (!secretKey) return { error: json({ error: "Stripe is not configured yet." }, 503) };
  const active = await resolvePaidActiveCustomer(secretKey, payload.id);
  if (!active) return { error: json({ error: "No active Pro subscription found." }, 403) };
  const quota = await readQuota(active.customerId, active.periodStart, active.aiLimit);
  return {
    access: {
      kind: "pro",
      ownerId: active.customerId,
      customerId: active.customerId,
      plan: active.plan,
      aiLimit: active.aiLimit,
      periodStart: active.periodStart,
      currentPeriodEnd: active.currentPeriodEnd,
      ...quota,
    },
  };
}

export function currentOwnerPeriod(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function publicAccessPayload(access, extra = {}) {
  return {
    active: true,
    plan: access.plan,
    aiLimit: access.aiLimit,
    aiUsed: access.used,
    aiRemaining: access.remaining,
    currentPeriodEnd: access.currentPeriodEnd || null,
    owner: access.kind === "owner",
    ...(access.sku ? { sku: access.sku } : {}),
    ...extra,
  };
}

export async function saveRecoveryCode(customerId, extra = {}) {
  const code = `RQ-${randomRecovery()}`;
  const store = await getAuthStore();
  const record = { customerId, createdAt: Date.now(), ...extra };
  await store.setJSON(`recovery/${sha256(code)}`, record);
  await store.setJSON(`recovery-owner/${customerId}`, { hash: sha256(code), createdAt: Date.now() });
  return code;
}

function randomRecovery() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = Buffer.from(cryptoRandom(10));
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

function cryptoRandom(length) {
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  return arr;
}

export async function lookupRecovery(code) {
  if (typeof code !== "string") return null;
  const normalized = code.trim().toUpperCase();
  if (!/^RQ-[A-Z0-9]{10}$/.test(normalized)) return null;
  const store = await getAuthStore();
  const entry = await readJSON(store, `recovery/${sha256(normalized)}`);
  return entry?.data || null;
}
