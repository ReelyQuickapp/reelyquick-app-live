import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { installStripeMock, installTestEnv, jpegDataUri, stripeState, authRequest } from "./helpers.mjs";
import { default as verifyPro } from "../netlify/functions/verify-pro.mjs";
import { default as restorePro } from "../netlify/functions/restore-pro.mjs";
import { default as customerPortal } from "../netlify/functions/customer-portal.mjs";
import { default as aiStart } from "../netlify/functions/ai-transition-start.mjs";
import { currentOwnerPeriod } from "../netlify/lib/access.mjs";
import { reserveQuota } from "../netlify/lib/quota.mjs";
import { sha256 } from "../netlify/lib/runtime.mjs";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const REVIEW_TTL_MS = 14 * 24 * 60 * 60 * 1000;

function makeReviewCode() {
  const body = [...randomBytes(10)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
  return `RQ-${body}`;
}

function enableReviewAccess(code) {
  process.env.REVIEW_ACCESS_CODE_HASH = sha256(code.trim().toUpperCase());
}

function decodeToken(token) {
  const [body] = String(token || "").split(".");
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
}

async function restore(code) {
  return restorePro(authRequest("https://app.reelyquickapp.com/.netlify/functions/restore-pro", {
    body: { recoveryCode: code },
  }));
}

test("matching reviewer code issues a 14-day review token and unlocks starter quota", async () => {
  installTestEnv();
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(`  ${code.toLowerCase()}  `);
  const body = await restored.json();
  assert.equal(restored.status, 200);
  assert.equal(body.active, true);
  assert.equal(body.plan, "starter");
  assert.equal(body.aiLimit, 5);
  assert.equal(body.aiUsed, 0);
  assert.equal(body.aiRemaining, 5);
  assert.equal(body.owner, false);
  assert.ok(body.sessionToken);

  const payload = decodeToken(body.sessionToken);
  assert.equal(payload.k, "review");
  assert.equal(payload.id, "review");
  assert.equal(payload.exp - payload.iat, REVIEW_TTL_MS);

  const verified = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
    body: {},
  }));
  const verifiedBody = await verified.json();
  assert.equal(verified.status, 200);
  assert.equal(verifiedBody.active, true);
  assert.equal(verifiedBody.plan, "starter");
  assert.equal(verifiedBody.aiLimit, 5);
  assert.equal(verifiedBody.sessionToken, body.sessionToken);
});

test("reviewer restore does not require Stripe", async () => {
  installTestEnv();
  delete process.env.STRIPE_SECRET_KEY;
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(code);
  const body = await restored.json();
  assert.equal(restored.status, 200);
  assert.equal(body.active, true);
  assert.equal(decodeToken(body.sessionToken).k, "review");
});

test("wrong code keeps the normal invalid recovery response when review access is enabled", async () => {
  installTestEnv();
  installStripeMock(stripeState());
  enableReviewAccess(makeReviewCode());

  const restored = await restore("RQ-ABCDEFGHJK");
  const body = await restored.json();
  assert.equal(restored.status, 401);
  assert.equal(body.error, "That recovery code is not valid.");
  assert.equal(body.sessionToken, undefined);
});

test("unset REVIEW_ACCESS_CODE_HASH leaves restore behavior unchanged", async () => {
  installTestEnv();
  installStripeMock(stripeState());
  const code = makeReviewCode();

  const withoutHash = await restore(code);
  const withoutHashBody = await withoutHash.json();
  assert.equal(withoutHash.status, 401);
  assert.equal(withoutHashBody.error, "That recovery code is not valid.");

  const claim = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { sessionId: "cs_test_123" },
  }));
  const claimed = await claim.json();
  assert.equal(claim.status, 200);
  assert.match(claimed.recoveryCode, /^RQ-[A-Z0-9]{10}$/);

  const paidRestore = await restore(claimed.recoveryCode);
  const paidBody = await paidRestore.json();
  assert.equal(paidRestore.status, 200);
  assert.equal(paidBody.active, true);
  assert.ok(paidBody.sessionToken);
  assert.equal(decodeToken(paidBody.sessionToken).k, "pro");
});

test("removing REVIEW_ACCESS_CODE_HASH revokes existing reviewer sessions", async () => {
  installTestEnv();
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(code);
  const body = await restored.json();
  assert.equal(restored.status, 200);

  delete process.env.REVIEW_ACCESS_CODE_HASH;

  const verified = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
    body: {},
  }));
  assert.equal(verified.status, 401);

  const portal = await customerPortal(authRequest("https://app.reelyquickapp.com/.netlify/functions/customer-portal", {
    token: body.sessionToken,
    body: {},
  }));
  assert.equal(portal.status, 401);
});

test("REVIEW_ACCESS_NOT_BEFORE rejects reviewer tokens issued at or before that time", async () => {
  installTestEnv();
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(code);
  const body = await restored.json();
  const payload = decodeToken(body.sessionToken);
  process.env.REVIEW_ACCESS_NOT_BEFORE = String(payload.iat);

  const verified = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    token: body.sessionToken,
    body: {},
  }));
  assert.equal(verified.status, 401);
});

test("reviewer AI quota is limited to 5 uses per month", async () => {
  installTestEnv();
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(code);
  const body = await restored.json();
  const period = currentOwnerPeriod();

  for (let i = 0; i < 5; i += 1) {
    const reserved = await reserveQuota("review", period, 5);
    assert.equal(reserved.ok, true);
  }
  const blocked = await reserveQuota("review", period, 5);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.remaining, 0);

  const ai = await aiStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/ai-transition-start", {
    token: body.sessionToken,
    body: {
      prompt: "cinematic morph",
      duration: "5",
      beforeImage: jpegDataUri(),
      afterImage: jpegDataUri(),
    },
  }));
  const aiBody = await ai.json();
  assert.equal(ai.status, 429);
  assert.equal(aiBody.aiLimit, 5);
  assert.equal(aiBody.aiRemaining, 0);
});

test("reviewer billing portal returns a friendly error", async () => {
  installTestEnv();
  const code = makeReviewCode();
  enableReviewAccess(code);

  const restored = await restore(code);
  const body = await restored.json();

  const portal = await customerPortal(authRequest("https://app.reelyquickapp.com/.netlify/functions/customer-portal", {
    token: body.sessionToken,
    body: {},
  }));
  const portalBody = await portal.json();
  assert.equal(portal.status, 403);
  assert.match(portalBody.error, /not available for reviewer access/i);
});

test("paid recovery restore still works while reviewer access is enabled", async () => {
  installTestEnv();
  installStripeMock(stripeState());
  enableReviewAccess(makeReviewCode());

  const claim = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { sessionId: "cs_test_123" },
  }));
  const claimed = await claim.json();
  const restored = await restore(claimed.recoveryCode);
  const body = await restored.json();
  assert.equal(restored.status, 200);
  assert.equal(body.active, true);
  assert.equal(decodeToken(body.sessionToken).k, "pro");
});
