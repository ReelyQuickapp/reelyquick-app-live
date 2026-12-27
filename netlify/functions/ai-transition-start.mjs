import {
  cleanEmail,
  envGet,
  incrementAiUsage,
  json,
  loadCustomer,
  resolveActivePro,
} from "../lib/pro-billing.mjs";

const FAL_ENDPOINT = "https://queue.fal.run/fal-ai/kling-video/v3/standard/image-to-video";

function isAllowedImage(value) {
  if (typeof value !== "string") return false;
  const image = value.trim();
  if (image.startsWith("data:image/")) return image.length < 4_500_000;
  try {
    const url = new URL(image);
    return url.protocol === "https:";
  } catch {
    return false;
  }
}

export default async (req) => {
  if (req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const falKey = envGet("FAL_KEY");
  if (!falKey) {
    return json({ error: "AI video generation is almost ready — FAL_KEY is not configured yet." }, 503);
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

  const customerId = typeof body.customerId === "string" ? body.customerId.trim() : "";
  const email = cleanEmail(body.email);
  if (!customerId && !email) {
    return json({ error: "An active Pro subscription is required for AI transitions." }, 403);
  }

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 3 || prompt.length > 1000) {
    return json({ error: "Prompt must be between 3 and 1000 characters." }, 400);
  }

  const duration = body.duration === "3" || body.duration === 3 ? "3" : "5";
  const beforeImage = typeof body.beforeImage === "string" ? body.beforeImage.trim() : "";
  const afterImage = typeof body.afterImage === "string" ? body.afterImage.trim() : "";
  if (!isAllowedImage(beforeImage) || !isAllowedImage(afterImage)) {
    return json({ error: "Before and After images must be data:image or https URLs." }, 400);
  }

  try {
    const verified = await resolveActivePro(secretKey, { customerId, email });
    if (verified.status !== 200 || !verified.body?.active) {
      return json({ error: "An active Pro subscription is required for AI transitions." }, 403);
    }

    const aiLimit = verified.body.aiLimit || 10;
    const aiUsed = verified.body.aiUsed || 0;
    if (aiUsed >= aiLimit) {
      return json({
        error: "Monthly AI transition limit reached. Upgrade to Pro Plus or wait until next month.",
        aiUsed,
        aiLimit,
        aiRemaining: 0,
      }, 429);
    }

    const falRes = await fetch(FAL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Key ${falKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        start_image_url: beforeImage,
        end_image_url: afterImage,
        prompt,
        duration,
        generate_audio: false,
        enable_safety_checker: true,
      }),
    });
    const data = await falRes.json().catch(() => ({}));
    if (!falRes.ok || !data.request_id) {
      const message = data?.detail || data?.error || data?.message || "Unable to start AI transition.";
      return json({ error: typeof message === "string" ? message : "Unable to start AI transition." }, falRes.status >= 400 ? falRes.status : 502);
    }

    const customer = await loadCustomer(secretKey, verified.body.customerId);
    const newUsed = aiUsed + 1;
    if (customer?.id) {
      const updated = await incrementAiUsage(secretKey, customer, newUsed);
      if (!updated.ok) {
        return json({ error: "AI transition started, but monthly usage could not be updated." }, 502);
      }
    }

    return json({
      requestId: data.request_id,
      statusUrl: data.status_url,
      responseUrl: data.response_url,
      aiUsed: newUsed,
      aiLimit,
      aiRemaining: Math.max(0, aiLimit - newUsed),
    });
  } catch {
    return json({ error: "Unable to start AI transition." }, 502);
  }
};
