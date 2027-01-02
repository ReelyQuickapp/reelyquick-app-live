import { resolveRequestAccess } from "../lib/access.mjs";
import { envGet, json, requireSessionSecret, resolveOrigin } from "../lib/runtime.mjs";

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requireSessionSecret()) return json({ error: "Session signing is not configured." }, 503);

  const secretKey = envGet("STRIPE_SECRET_KEY");
  if (!secretKey) return json({ error: "Stripe is not configured yet." }, 503);

  const origin = resolveOrigin(req);
  if (!origin) return json({ error: "Billing origin is not allowed." }, 400);

  const resolved = await resolveRequestAccess(req);
  if (resolved.error) return resolved.error;
  if (resolved.access.kind === "review") {
    return json({ error: "Billing portal is not available for reviewer access." }, 403);
  }
  if (resolved.access.kind !== "pro" || !resolved.access.customerId) {
    return json({ error: "Billing portal is only available for paid Pro subscriptions." }, 403);
  }

  const params = new URLSearchParams();
  params.set("customer", resolved.access.customerId);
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
