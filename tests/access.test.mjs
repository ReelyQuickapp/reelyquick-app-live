import test from "node:test";
import assert from "node:assert/strict";
import { installStripeMock, installTestEnv, jpegDataUri, stripeState, authRequest } from "./helpers.mjs";
import { default as verifyPro } from "../netlify/functions/verify-pro.mjs";
import { default as restorePro } from "../netlify/functions/restore-pro.mjs";
import { default as customerPortal } from "../netlify/functions/customer-portal.mjs";
import { default as aiStart } from "../netlify/functions/ai-transition-start.mjs";
import { default as aiStatus } from "../netlify/functions/ai-transition-status.mjs";
import { default as pairStart } from "../netlify/functions/owner-pair-start.mjs";
import { default as pairStatus } from "../netlify/functions/owner-pair-status.mjs";
import { reserveQuota, refundQuotaOnce, saveJob } from "../netlify/lib/quota.mjs";

test("email or customer id alone cannot restore Pro, open billing, or start AI", async () => {
  installTestEnv();
  installStripeMock(stripeState());

  const restore = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { email: "paid@example.com", customerId: "cus_TEST123" },
  }));
  assert.equal(restore.status, 401);

  const portal = await customerPortal(authRequest("https://app.reelyquickapp.com/.netlify/functions/customer-portal", {
    body: { customerId: "cus_TEST123" },
  }));
  assert.equal(portal.status, 401);

  const ai = await aiStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/ai-transition-start", {
    body: {
      email: "paid@example.com",
      customerId: "cus_TEST123",
      prompt: "cinematic morph",
      duration: "5",
      beforeImage: jpegDataUri(),
      afterImage: jpegDataUri(),
    },
  }));
  assert.equal(ai.status, 401);
});

test("paid checkout does not grant Pro after the subscription is canceled", async () => {
  installTestEnv();
  installStripeMock(stripeState({ status: "canceled" }));
  const res = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { sessionId: "cs_test_123" },
  }));
  const data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.active, false);
  assert.equal(data.sessionToken, undefined);
});

test("checkout claim issues a session and recovery code, then restore works", async () => {
  installTestEnv();
  installStripeMock(stripeState());
  const claim = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { sessionId: "cs_test_123" },
  }));
  const claimed = await claim.json();
  assert.equal(claim.status, 200);
  assert.equal(claimed.active, true);
  assert.ok(claimed.sessionToken);
  assert.match(claimed.recoveryCode, /^RQ-[A-Z0-9]{10}$/);

  const restored = await restorePro(authRequest("https://app.reelyquickapp.com/.netlify/functions/restore-pro", {
    body: { recoveryCode: claimed.recoveryCode },
  }));
  const restoredBody = await restored.json();
  assert.equal(restored.status, 200);
  assert.equal(restoredBody.active, true);
  assert.ok(restoredBody.sessionToken);
});

test("concurrent quota reservation cannot exceed the limit", async () => {
  installTestEnv();
  const results = await Promise.all(Array.from({ length: 12 }, () => reserveQuota("cus_TEST123", 1700000000, 10)));
  const wins = results.filter((item) => item.ok);
  assert.equal(wins.length, 10);
  assert.equal(results.filter((item) => !item.ok).length, 2);
});

test("quota refund happens once", async () => {
  installTestEnv();
  const reserved = await reserveQuota("cus_TEST123", 1700000000, 10);
  assert.equal(reserved.ok, true);
  await saveJob({
    requestId: "req_refund_1",
    ownerId: "cus_TEST123",
    periodStart: 1700000000,
    limit: 10,
    refunded: false,
  });
  const first = await refundQuotaOnce("req_refund_1");
  const second = await refundQuotaOnce("req_refund_1");
  assert.equal(first.refunded, true);
  assert.equal(second.refunded, false);
  assert.equal(first.used, 0);
});

test("owner pairing is one-time and requires the device secret", async () => {
  installTestEnv();
  const secret = "a".repeat(40);
  const started = await pairStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-start", {
    body: { deviceSecret: secret },
  }));
  const startBody = await started.json();
  assert.equal(started.status, 200);
  assert.match(startBody.code, /^[A-Z0-9]{6}$/);

  const pending = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: secret, code: startBody.code },
  }));
  assert.equal((await pending.json()).status, "pending");

  await globalThis.__RQ_TEST_STORE.setJSON(`owner-approve/${startBody.code}`, { approved: true });

  const wrong = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: "b".repeat(40), code: startBody.code },
  }));
  assert.equal(wrong.status, 404);

  const approved = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: secret, code: startBody.code },
  }));
  const approvedBody = await approved.json();
  assert.equal(approved.status, 200);
  assert.equal(approvedBody.owner, true);
  assert.ok(approvedBody.sessionToken);

  const reused = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: secret, code: startBody.code },
  }));
  assert.equal(reused.status, 410);
});

test("reopening owner sign-in reuses a pending pairing and claims an approved one", async () => {
  installTestEnv();
  const secret = "c".repeat(40);
  const first = await pairStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-start", {
    body: { deviceSecret: secret },
  }));
  const firstBody = await first.json();
  const second = await pairStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-start", {
    body: { deviceSecret: secret },
  }));
  const secondBody = await second.json();
  assert.equal(second.status, 200);
  assert.equal(secondBody.code, firstBody.code);
  assert.equal(secondBody.status, "pending");

  await globalThis.__RQ_TEST_STORE.setJSON(`owner-approve/${firstBody.code}`, { approved: true });

  const reopen = await pairStart(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-start", {
    body: { deviceSecret: secret },
  }));
  const reopenBody = await reopen.json();
  assert.equal(reopen.status, 200);
  assert.equal(reopenBody.code, firstBody.code);
  assert.equal(reopenBody.status, "approved");

  const stranger = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: "d".repeat(40), code: firstBody.code },
  }));
  assert.equal(stranger.status, 404);

  const claimed = await pairStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/owner-pair-status", {
    body: { deviceSecret: secret, code: reopenBody.code },
  }));
  const claimedBody = await claimed.json();
  assert.equal(claimed.status, 200);
  assert.equal(claimedBody.owner, true);
  assert.ok(claimedBody.sessionToken);
});

test("status lookup rejects another caller's job and client fal URLs", async () => {
  installTestEnv();
  installStripeMock(stripeState());
  const claim = await verifyPro(authRequest("https://app.reelyquickapp.com/.netlify/functions/verify-pro", {
    body: { sessionId: "cs_test_123" },
  }));
  const claimed = await claim.json();
  await saveJob({
    requestId: "req_owner_job",
    ownerId: "cus_OTHER",
    periodStart: 1700000000,
    statusUrl: "https://queue.fal.run/fal-ai/kling-video/v3/standard/image-to-video/requests/req_owner_job/status",
    responseUrl: "https://queue.fal.run/fal-ai/kling-video/v3/standard/image-to-video/requests/req_owner_job",
    refunded: false,
  });

  const stolen = await aiStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/ai-transition-status?requestId=req_owner_job", {
    method: "GET",
    token: claimed.sessionToken,
  }));
  assert.equal(stolen.status, 404);

  const urlAttack = await aiStatus(authRequest("https://app.reelyquickapp.com/.netlify/functions/ai-transition-status", {
    token: claimed.sessionToken,
    body: {
      requestId: "req_owner_job",
      statusUrl: "https://queue.fal.run/fal-ai/kling-video/evil",
    },
  }));
  assert.equal(urlAttack.status, 400);
});
