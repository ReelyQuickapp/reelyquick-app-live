const ALLOWED_ORIGINS = new Set([
  "https://app.reelyquickapp.com",
  "https://reelyquickapp.com",
]);

function json(data, status = 200) {
  return Response.json(data, { status });
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (url.protocol === "https:" && url.hostname.endsWith(".netlify.app")) return true;
  if (url.protocol === "http:" && url.hostname === "localhost") return true;
  return false;
}

function resolveOrigin(req) {
  const headerOrigin = req.headers.get("origin");
  if (headerOrigin) {
    return isAllowedOrigin(headerOrigin) ? headerOrigin : null;
  }
  try {
    const requestOrigin = new URL(req.url).origin;
    return isAllowedOrigin(requestOrigin) ? requestOrigin : null;
  } catch {
    return null;
  }
}

function cleanEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const secretKey = Netlify.env.get("STRIPE_SECRET_KEY");
  const priceId = Netlify.env.get("STRIPE_PRO_PRICE_ID");
  if (!secretKey || !priceId) {
    return json({ error: "Stripe checkout is not configured yet." }, 503);
  }

  const origin = resolveOrigin(req);
  if (!origin) {
    return json({ error: "Checkout origin is not allowed." }, 400);
  }

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const params = new URLSearchParams();
  params.set("mode", "subscription");
  params.set("line_items[0][price]", priceId);
  params.set("line_items[0][quantity]", "1");
  params.set("allow_promotion_codes", "true");
  params.set("success_url", `${origin}/?pro_session={CHECKOUT_SESSION_ID}`);
  params.set("cancel_url", `${origin}/?pro_canceled=1`);

  const customerEmail = cleanEmail(body.customer_email || body.email);
  if (customerEmail) params.set("customer_email", customerEmail);

  try {
    const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    const data = await stripeRes.json().catch(() => ({}));
    if (!stripeRes.ok || !data.url) {
      const message = data?.error?.message || "Unable to start Stripe Checkout.";
      return json({ error: message }, stripeRes.status >= 400 ? stripeRes.status : 502);
    }
    return json({ url: data.url });
  } catch {
    return json({ error: "Unable to reach Stripe Checkout." }, 502);
  }
};
