import { createMemoryStore } from "../netlify/lib/store.mjs";

export const TEST_SECRET = "test-session-secret-value-32chars!!";
export const STARTER_PRICE = "price_starter_test";
export const PLUS_PRICE = "price_plus_test";

export function installTestEnv() {
  process.env.SESSION_SECRET = TEST_SECRET;
  process.env.STRIPE_SECRET_KEY = "sk_test_dummy";
  process.env.STRIPE_PRO_STARTER_PRICE_ID = STARTER_PRICE;
  process.env.STRIPE_PRO_PLUS_PRICE_ID = PLUS_PRICE;
  process.env.FAL_KEY = "fal_test_dummy";
  delete process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  delete process.env.GOOGLE_PLAY_RTDN_AUDIENCE;
  delete process.env.REVIEW_ACCESS_CODE_HASH;
  delete process.env.REVIEW_ACCESS_NOT_BEFORE;
  globalThis.Netlify = { env: { get: (key) => process.env[key] } };
  globalThis.__RQ_TEST_STORE = createMemoryStore();
}

export function jpegDataUri(width = 320, height = 320) {
  const bytes = Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    0xff, 0xd9,
  ]);
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

export function stripeState(overrides = {}) {
  return {
    customerId: "cus_TEST123",
    status: "active",
    priceId: STARTER_PRICE,
    periodStart: 1700000000,
    periodEnd: 1702600000,
    sessionId: "cs_test_123",
    paymentStatus: "paid",
    ...overrides,
  };
}

export function installStripeMock(state) {
  globalThis.__RQ_FETCH = async (url) => {
    const href = String(url);
    if (href.includes("/checkout/sessions/")) {
      return Response.json({
        id: state.sessionId,
        payment_status: state.paymentStatus,
        customer: state.customerId,
        subscription: {
          id: "sub_TEST",
          status: state.status,
          current_period_start: state.periodStart,
          current_period_end: state.periodEnd,
          items: { data: [{ price: { id: state.priceId } }] },
        },
      });
    }
    if (href.includes("/subscriptions?")) {
      const active = state.status === "active" || state.status === "trialing";
      return Response.json({
        data: active ? [{
          id: "sub_TEST",
          status: state.status,
          current_period_start: state.periodStart,
          current_period_end: state.periodEnd,
          items: { data: [{ price: { id: state.priceId } }] },
        }] : [{
          id: "sub_TEST",
          status: state.status,
          items: { data: [{ price: { id: state.priceId } }] },
        }],
      });
    }
    if (href.includes("/subscriptions/")) {
      return Response.json({
        id: "sub_TEST",
        status: state.status,
        current_period_start: state.periodStart,
        current_period_end: state.periodEnd,
        items: { data: [{ price: { id: state.priceId } }] },
      });
    }
    return Response.json({ error: { message: "unexpected stripe url" } }, { status: 500 });
  };
}

export function authRequest(url, { method = "POST", token, body } = {}) {
  const headers = { "content-type": "application/json", origin: "https://app.reelyquickapp.com" };
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}
