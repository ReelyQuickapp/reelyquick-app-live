import { cleanEmail, envGet } from "./runtime.mjs";

export function isActiveStatus(status) {
  return status === "active" || status === "trialing";
}

export function starterPriceId() {
  return envGet("STRIPE_PRO_STARTER_PRICE_ID") || envGet("STRIPE_PRO_PRICE_ID") || "";
}

export function plusPriceId() {
  return envGet("STRIPE_PRO_PLUS_PRICE_ID") || "";
}

export function configuredPriceIds() {
  return new Set([starterPriceId(), plusPriceId()].filter(Boolean));
}

export async function stripeGet(secretKey, path) {
  const fetchImpl = globalThis.__RQ_FETCH || fetch;
  const res = await fetchImpl(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

function firstPriceId(subscription) {
  const item = subscription?.items?.data?.[0];
  const price = item?.price || item?.plan || null;
  return typeof price === "string" ? price : price?.id || "";
}

export function planFromSubscription(subscription) {
  const priceId = firstPriceId(subscription);
  const plusId = plusPriceId();
  const starterId = starterPriceId();
  if (plusId && priceId === plusId) return { plan: "plus", aiLimit: 20, priceId };
  if (starterId && priceId === starterId) return { plan: "starter", aiLimit: 10, priceId };
  return null;
}

export async function loadSubscription(secretKey, subscription) {
  if (!subscription) return null;
  const id = typeof subscription === "string" ? subscription : subscription.id;
  if (!id) return null;
  const result = await stripeGet(
    secretKey,
    `subscriptions/${encodeURIComponent(id)}?expand[]=items.data.price`,
  );
  return result.ok ? result.data : null;
}

export async function findActiveConfiguredSubscription(secretKey, customerId) {
  const result = await stripeGet(
    secretKey,
    `subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=10&expand[]=data.items.data.price`,
  );
  if (!result.ok) return null;
  const subs = Array.isArray(result.data?.data) ? result.data.data : [];
  return subs.find((sub) => isActiveStatus(sub?.status) && planFromSubscription(sub)) || null;
}

export async function loadCheckoutSession(secretKey, sessionId) {
  if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) return { error: "Invalid checkout session.", status: 400 };
  const result = await stripeGet(
    secretKey,
    `checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription&expand[]=subscription.items.data.price`,
  );
  if (!result.ok) {
    return { error: result.data?.error?.message || "Unable to verify checkout session.", status: result.status >= 400 ? result.status : 502 };
  }
  return { session: result.data };
}

export async function resolvePaidActiveCustomer(secretKey, customerId) {
  if (!/^cus_[A-Za-z0-9]+$/.test(customerId || "")) return null;
  const subscription = await findActiveConfiguredSubscription(secretKey, customerId);
  if (!subscription) return null;
  const plan = planFromSubscription(subscription);
  if (!plan) return null;
  return {
    customerId,
    subscription,
    plan: plan.plan,
    aiLimit: plan.aiLimit,
    periodStart: subscription.current_period_start || 0,
    currentPeriodEnd: subscription.current_period_end || null,
  };
}

export function checkoutCustomerId(session) {
  return typeof session?.customer === "string" ? session.customer : session?.customer?.id || "";
}

export function checkoutEmail(session) {
  return cleanEmail(session?.customer_details?.email || session?.customer_email || "");
}
