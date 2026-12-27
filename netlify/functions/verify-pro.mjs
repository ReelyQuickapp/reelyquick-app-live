import { cleanEmail, envGet, json, resolveActivePro } from "../lib/pro-billing.mjs";

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const secretKey = envGet("STRIPE_SECRET_KEY");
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
    const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
    const customerId = typeof body.customerId === "string" ? body.customerId.trim() : "";
    const email = cleanEmail(body.email);

    if (sessionId) {
      const result = await resolveActivePro(secretKey, { sessionId });
      return json(result.body, result.status);
    }
    if (customerId) {
      const result = await resolveActivePro(secretKey, { customerId, email });
      return json(result.body, result.status);
    }
    if (email) {
      const result = await resolveActivePro(secretKey, { email });
      return json(result.body, result.status);
    }

    return json({ error: "Provide a checkout session, customer, or email." }, 400);
  } catch {
    return json({ error: "Unable to verify Pro access." }, 502);
  }
};
