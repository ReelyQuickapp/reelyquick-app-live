function json(data, status = 200) {
  return Response.json(data, { status });
}

function cleanEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

function isActiveStatus(status) {
  return status === "active" || status === "trialing";
}

async function stripeGet(secretKey, path) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function subscriptionIsActive(secretKey, subscription) {
  if (!subscription) return false;
  if (typeof subscription === "object") return isActiveStatus(subscription.status);
  if (typeof subscription !== "string") return false;
  const result = await stripeGet(secretKey, `subscriptions/${encodeURIComponent(subscription)}`);
  return result.ok && isActiveStatus(result.data?.status);
}

async function verifySession(secretKey, sessionId) {
  if (typeof sessionId !== "string" || !/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
    return { status: 400, body: { error: "Invalid checkout session." } };
  }

  const result = await stripeGet(
    secretKey,
    `checkout/sessions/${encodeURIComponent(sessionId)}?expand[]=subscription`,
  );
  if (!result.ok) {
    const message = result.data?.error?.message || "Unable to verify checkout session.";
    return { status: result.status >= 400 ? result.status : 502, body: { error: message } };
  }

  const session = result.data || {};
  const paid = session.payment_status === "paid";
  const subActive = await subscriptionIsActive(secretKey, session.subscription);
  if (!paid && !subActive) {
    return { status: 200, body: { active: false } };
  }

  const email = cleanEmail(session.customer_details?.email || session.customer_email || "") || null;
  const customerId = typeof session.customer === "string" ? session.customer : session.customer?.id || null;
  return {
    status: 200,
    body: { active: true, email, customerId, plan: "pro_monthly" },
  };
}

async function customerHasActiveSub(secretKey, customerId) {
  const result = await stripeGet(
    secretKey,
    `subscriptions?customer=${encodeURIComponent(customerId)}&status=all&limit=10`,
  );
  if (!result.ok) return false;
  const subs = Array.isArray(result.data?.data) ? result.data.data : [];
  return subs.some((sub) => isActiveStatus(sub?.status));
}

async function verifyEmail(secretKey, email) {
  const result = await stripeGet(
    secretKey,
    `customers?email=${encodeURIComponent(email)}&limit=5`,
  );
  if (!result.ok) {
    const message = result.data?.error?.message || "Unable to look up that email.";
    return { status: result.status >= 400 ? result.status : 502, body: { error: message } };
  }

  const customers = Array.isArray(result.data?.data) ? result.data.data : [];
  for (const customer of customers) {
    if (!customer?.id) continue;
    if (await customerHasActiveSub(secretKey, customer.id)) {
      return {
        status: 200,
        body: { active: true, email, customerId: customer.id, plan: "pro_monthly" },
      };
    }
  }

  return {
    status: 200,
    body: { active: false, message: "No active Pro subscription found for that email." },
  };
}

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const secretKey = Netlify.env.get("STRIPE_SECRET_KEY");
  if (!secretKey) {
    return json({ error: "Stripe is not configured yet." }, 503);
  }

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  try {
    if (body.sessionId) {
      const result = await verifySession(secretKey, String(body.sessionId).trim());
      return json(result.body, result.status);
    }

    const email = cleanEmail(body.email);
    if (email) {
      const result = await verifyEmail(secretKey, email);
      return json(result.body, result.status);
    }

    return json({ error: "Provide a checkout session or email." }, 400);
  } catch {
    return json({ error: "Unable to verify Pro access." }, 502);
  }
};
