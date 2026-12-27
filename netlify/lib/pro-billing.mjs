export function envGet(name) {
  try {
    if (typeof Netlify !== "undefined" && Netlify?.env?.get) {
      const value = Netlify.env.get(name);
      if (value) return value;
    }
  } catch {
    // Fall through to process.env for local/runtime compatibility.
  }
  return process.env[name];
}

export function json(data, status = 200) {
  return Response.json(data, { status });
}

export function cleanEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

export function isActiveStatus(status) {
  return status === "active" || status === "trialing";
}

export function utcYearMonth(date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}_${month}`;
}

export function aiUsageKey(date = new Date()) {
  return `ai_uses_${utcYearMonth(date)}`;
}

export async function stripeGet(secretKey, path) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function stripePostForm(secretKey, path, params) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params.toString(),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export function starterPriceId() {
  return envGet("STRIPE_PRO_STARTER_PRICE_ID") || envGet("STRIPE_PRO_PRICE_ID") || "";
}

export function plusPriceId() {
  return envGet("STRIPE_PRO_PLUS_PRICE_ID") || "";
}

function firstPrice(subscription) {
  const item = subscription?.items?.data?.[0];
  return item?.price || item?.plan || null;
}

export function planFromSubscription(subscription) {
  const price = firstPrice(subscription);
  const priceId = typeof price === "string" ? price : price?.id;
  const amount = Number(
    (typeof price === "object" && price
      ? price.unit_amount ?? price.amount
      : 0) || 0,
  );
  const plusId = plusPriceId();
  if ((plusId && priceId === plusId) || amount >= 1900) {
    return { plan: "plus", aiLimit: 20 };
  }
  return { plan: "starter", aiLimit: 10 };
}

export function readAiUsed(customer) {
  const raw = customer?.metadata?.[aiUsageKey()];
  const used = Number.parseInt(raw ?? "0", 10);
  return Number.isFinite(used) && used > 0 ? used : 0;
}

export async function loadSubscription(secretKey, subscription) {
  if (!subscription) return null;
  if (typeof subscription === "object" && subscription.items?.data) return subscription;
  const id = typeof subscription === "string" ? subscription : subscription.id;
  if (!id) return typeof subscription === "object" ? subscription : null;
  const result = await stripeGet(
    secretKey,
    `subscriptions/${encodeURIComponent(id)}?expand[]=items.data.price`,
  );
  return result.ok ? result.data : null;
}

export async function findActiveSubscription(secretKey, customerId) {
  const result = await stripeGet(
    secretKey,
    `subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=10&expand[]=data.items.data.price`,
  );
  if (!result.ok) return null;
  const subs = Array.isArray(result.data?.data) ? result.data.data : [];
  return subs.find((sub) => isActiveStatus(sub?.status)) || null;
}

export async function loadCustomer(secretKey, customerId) {
  if (!customerId) return null;
  const result = await stripeGet(secretKey, `customers/${encodeURIComponent(customerId)}`);
  return result.ok ? result.data : null;
}

export function buildProPayload({ email, customer, subscription }) {
  const { plan, aiLimit } = planFromSubscription(subscription);
  const aiUsed = readAiUsed(customer);
  return {
    active: true,
    plan,
    aiLimit,
    aiUsed,
    aiRemaining: Math.max(0, aiLimit - aiUsed),
    customerId: customer?.id || null,
    email: email || customer?.email || null,
    currentPeriodEnd: subscription?.current_period_end || null,
  };
}

export async function resolveActivePro(secretKey, { customerId, email, sessionId } = {}) {
  if (sessionId) {
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      return { status: 400, body: { error: "Invalid checkout session." } };
    }
    const sessionRes = await stripeGet(
      secretKey,
      `checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription&expand[]=subscription.items.data.price`,
    );
    if (!sessionRes.ok) {
      return {
        status: sessionRes.status >= 400 ? sessionRes.status : 502,
        body: { error: sessionRes.data?.error?.message || "Unable to verify checkout session." },
      };
    }
    const session = sessionRes.data || {};
    const subscription = await loadSubscription(secretKey, session.subscription);
    const paid = session.payment_status === "paid";
    const subActive = subscription && isActiveStatus(subscription.status);
    if (!paid && !subActive) return { status: 200, body: { active: false } };
    const id = typeof session.customer === "string" ? session.customer : session.customer?.id;
    const customer = (await loadCustomer(secretKey, id)) || { id, email: session.customer_details?.email || session.customer_email };
    const resolvedEmail = cleanEmail(session.customer_details?.email || session.customer_email || customer?.email || "") || null;
    return { status: 200, body: buildProPayload({ email: resolvedEmail, customer, subscription }) };
  }

  let customer = null;
  if (customerId) {
    if (!/^cus_[A-Za-z0-9]+$/.test(customerId)) {
      return { status: 400, body: { error: "Invalid customerId." } };
    }
    customer = await loadCustomer(secretKey, customerId);
  } else if (email) {
    const list = await stripeGet(secretKey, `customers?email=${encodeURIComponent(email)}&limit=5`);
    if (!list.ok) {
      return {
        status: list.status >= 400 ? list.status : 502,
        body: { error: list.data?.error?.message || "Unable to look up that email." },
      };
    }
    const customers = Array.isArray(list.data?.data) ? list.data.data : [];
    for (const candidate of customers) {
      if (!candidate?.id) continue;
      const sub = await findActiveSubscription(secretKey, candidate.id);
      if (sub) {
        return { status: 200, body: buildProPayload({ email, customer: candidate, subscription: sub }) };
      }
    }
    return {
      status: 200,
      body: { active: false, message: "No active Pro subscription found for that email." },
    };
  }

  if (!customer?.id) {
    return { status: 200, body: { active: false, message: "No active Pro subscription found." } };
  }
  const subscription = await findActiveSubscription(secretKey, customer.id);
  if (!subscription) {
    return { status: 200, body: { active: false, message: "No active Pro subscription found." } };
  }
  return {
    status: 200,
    body: buildProPayload({
      email: email || cleanEmail(customer.email || "") || null,
      customer,
      subscription,
    }),
  };
}

export async function incrementAiUsage(secretKey, customer, nextUsed) {
  const params = new URLSearchParams();
  params.set(`metadata[${aiUsageKey()}]`, String(nextUsed));
  return stripePostForm(secretKey, `customers/${encodeURIComponent(customer.id)}`, params);
}
