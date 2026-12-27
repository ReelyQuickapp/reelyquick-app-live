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

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const secretKey = Netlify.env.get("STRIPE_SECRET_KEY");
  if (!secretKey) {
    return json({ error: "Stripe is not configured yet." }, 503);
  }

  const origin = resolveOrigin(req);
  if (!origin) {
    return json({ error: "Billing origin is not allowed." }, 400);
  }

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  const customerId = typeof body.customerId === "string" ? body.customerId.trim() : "";
  if (!/^cus_[A-Za-z0-9]+$/.test(customerId)) {
    return json({ error: "A valid customerId is required." }, 400);
  }

  const params = new URLSearchParams();
  params.set("customer", customerId);
  params.set("return_url", `${origin}/`);

  try {
    const stripeRes = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
    });
    const data = await stripeRes.json().catch(() => ({}));
    if (!stripeRes.ok || !data.url) {
      const message = data?.error?.message || "Unable to open the billing portal.";
      return json({ error: message }, stripeRes.status >= 400 ? stripeRes.status : 502);
    }
    return json({ url: data.url });
  } catch {
    return json({ error: "Unable to reach Stripe billing." }, 502);
  }
};
