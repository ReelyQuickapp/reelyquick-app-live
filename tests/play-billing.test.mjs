import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { installTestEnv, authRequest } from "./helpers.mjs";
import { default as playVerify } from "../netlify/functions/play-verify.mjs";
import { default as restorePro } from "../netlify/functions/restore-pro.mjs";
import { default as verifyPro } from "../netlify/functions/verify-pro.mjs";
import { default as playRtdn } from "../netlify/functions/play-rtdn.mjs";
import { issueAccessToken, resolveRequestAccess } from "../netlify/lib/access.mjs";
import { verifySessionToken } from "../netlify/lib/runtime.mjs";
import {
  PLAY_BASE_PLAN_ID,
  PLAY_SKUS,
  hashPurchaseToken,
  itemMatchesConfiguredPlan,
  planFromSku,
  playQuotaOwnerId,
  resetPlayRuntimeCache,
} from "../netlify/lib/play-billing.mjs";
import { quotaKey, reserveQuota } from "../netlify/lib/quota.mjs";

const PURCHASE_TOKEN = "play-purchase-token-abc123";
const STARTER_SKU = PLAY_SKUS.starter;
const PLUS_SKU = PLAY_SKUS.plus;

function installPlayEnv() {
  installTestEnv();
  resetPlayRuntimeCache();
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({
    client_email: "play-billing@example.iam.gserviceaccount.com",
    private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
    token_uri: "https://oauth2.googleapis.com/token",
  });
}

function playPurchase(overrides = {}) {
  const expiry = overrides.expiryTime || new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
  return {
    subscriptionState: "SUBSCRIPTION_STATE_ACTIVE",
    acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING",
    startTime: new Date().toISOString(),
    lineItems: [{
      productId: overrides.sku || STARTER_SKU,
      expiryTime: expiry,
      offerDetails: { basePlanId: PLAY_BASE_PLAN_ID },
    }],
    ...overrides,
    lineItems: overrides.lineItems || [{
      productId: overrides.sku || STARTER_SKU,
      expiryTime: expiry,
      offerDetails: { basePlanId: PLAY_BASE_PLAN_ID },
    }],
  };
}

function installPlayMock(state) {
  const calls = { google: 0, acknowledge: 0, token: 0 };
  globalThis.__RQ_FETCH = async (url, options = {}) => {
    const href = String(url);
    if (href.includes("oauth2.googleapis.com/token")) {
      calls.token += 1;
      return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    }
    if (href.includes("/purchases/subscriptionsv2/tokens/")) {
      calls.google += 1;
      if (state.missing) return Response.json({ error: { message: "not found" } }, { status: 404 });
      return Response.json(playPurchase(state));
    }
    if (href.includes(":acknowledge")) {
      calls.acknowledge += 1;
      state.acknowledgementState = "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    return Response.json({ error: { message: `unexpected url ${href}` } }, { status: 500 });
  };
  return calls;
}

test("SKU mapping assigns starter and plus plans and quotas", () => {
  assert.deepEqual(planFromSku(STARTER_SKU), { plan: "starter", aiLimit: 10, sku: STARTER_SKU });
  assert.deepEqual(planFromSku(PLUS_SKU), { plan: "plus", aiLimit: 20, sku: PLUS_SKU });
  assert.equal(planFromSku("unknown_sku"), null);
  assert.equal(planFromSku(""), null);
  assert.equal(PLAY_BASE_PLAN_ID, "monthly");
  assert.equal(itemMatchesConfiguredPlan({ productId: STARTER_SKU, offerDetails: { basePlanId: "monthly" } }), true);
  assert.equal(itemMatchesConfiguredPlan({ productId: PLUS_SKU, offerDetails: { basePlanId: "yearly" } }), false);
  assert.equal(itemMatchesConfiguredPlan({ productId: STARTER_SKU }), true);
});

test("play tokens issue and validate", () => {
  installPlayEnv();
  const token = issueAccessToken({ kind: "play", customerId: "abc123hash", periodStart: 1700000000 });
  assert.ok(token);
  const payload = verifySessionToken(token);
  assert.equal(payload.k, "play");
  assert.equal(payload.id, "abc123hash");
  assert.equal(payload.p, 1700000000);
  assert.equal(verifySessionToken(`${token}x`), null);
});

test("missing Play config returns 503 without crashing", async () => {
  installTestEnv();
  const res = await playVerify(authRequest("https://app.reelyquickapp.com/.netlify/functions/play-verify", {
    body: { purchaseToken: PURCHASE_TOKEN, sku: STARTER_SKU },
  }));
  const data = await res.json();
  assert.equal(res.status, 503);
  assert.equal(data.error, "Play billing not configured");
});

test("play-verify acknowledges, issues a play session, and restore-pro accepts the recovery code", async () => {
  installPlayEnv();
  const state = { sku: PLUS_SKU };
  const calls = installPlayMock(state);

  const verified = await playVerify(authRequest("https://app.reelyquickapp.com/.netlify/functions/play-verify", {
    body: { purchaseToken: PURCHASE_TOKEN, sku: PLUS_SKU },
  }));
  const body = await verified.json();
  assert.equal(verified.status, 200);
  assert.equal(body.active, true);
  assert.equal(body.plan, "plus");
  assert.equal(body.aiLimit, 20);
  assert.equal(body.sku, PLUS_SKU);
  assert.ok(body.sessionToken);
  assert.match(body.recoveryCode, /^RQ-[A-Z0-9]{10}$/);
  assert.equal(verifySessionToken(body.sessionToken).k, "play");
  assert.equal(calls.acknowledge, 1);

  const access = await resolveRequestAccess(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
  }));
  assert.equal(access.error, undefined);
  assert.equal(access.access.kind, "play");
  assert.equal(access.access.plan, "plus");
  assert.equal(access.access.ownerId, playQuotaOwnerId(hashPurchaseToken(PURCHASE_TOKEN)));
  assert.equal(quotaKey(access.access.ownerId, access.access.periodStart), `play/${hashPurchaseToken(PURCHASE_TOKEN)}/${access.access.periodStart}`);

  const reserved = await reserveQuota(access.access.ownerId, access.access.periodStart, access.access.aiLimit);
  assert.equal(reserved.ok, true);
  const storedQuota = await globalThis.__RQ_TEST_STORE.get(`play/${hashPurchaseToken(PURCHASE_TOKEN)}/${access.access.periodStart}`, { type: "json" });
  assert.equal(storedQuota.used, 1);

  const googleCallsAfterVerify = calls.google;
  const cached = await resolveRequestAccess(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
  }));
  assert.equal(cached.access.plan, "plus");
  assert.equal(calls.google, googleCallsAfterVerify);

  const restored = await restorePro(authRequest("https://app.reelyquickapp.com/.netlify/functions/restore-pro", {
    body: { recoveryCode: body.recoveryCode },
  }));
  const restoredBody = await restored.json();
  assert.equal(restored.status, 200);
  assert.equal(restoredBody.active, true);
  assert.equal(restoredBody.plan, "plus");
  assert.ok(restoredBody.sessionToken);
});

test("expired Play subscriptions lose access after cache invalidation", async () => {
  installPlayEnv();
  const state = { sku: STARTER_SKU };
  installPlayMock(state);
  const verified = await playVerify(authRequest("https://app.reelyquickapp.com/.netlify/functions/play-verify", {
    body: { purchaseToken: PURCHASE_TOKEN, sku: STARTER_SKU },
  }));
  const body = await verified.json();
  assert.equal(verified.status, 200);

  state.subscriptionState = "SUBSCRIPTION_STATE_EXPIRED";
  state.expiryTime = new Date(Date.now() - 1000).toISOString();
  const stillCached = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
  }));
  assert.equal(stillCached.status, 200);

  const note = {
    version: "1.0",
    packageName: "com.reelyquickapp.app",
    subscriptionNotification: {
      version: "1.0",
      notificationType: 13,
      purchaseToken: PURCHASE_TOKEN,
    },
  };
  const rtdn = await playRtdn(authRequest("https://app.reelyquickapp.com/.netlify/functions/play-rtdn", {
    body: { message: { data: Buffer.from(JSON.stringify(note)).toString("base64") } },
  }));
  assert.equal(rtdn.status, 200);

  const denied = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
  }));
  assert.equal(denied.status, 403);
});

test("play access fails closed when the Play service account is missing", async () => {
  installPlayEnv();
  installPlayMock({ sku: STARTER_SKU, acknowledgementState: "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" });
  const verified = await playVerify(authRequest("https://app.reelyquickapp.com/.netlify/functions/play-verify", {
    body: { purchaseToken: PURCHASE_TOKEN, sku: STARTER_SKU },
  }));
  const body = await verified.json();
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  const res = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
  }));
  const data = await res.json();
  assert.equal(res.status, 503);
  assert.equal(data.error, "Play billing not configured");
});
