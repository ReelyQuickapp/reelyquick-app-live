import { resolveRequestAccess } from "../lib/access.mjs";
import { decodeDataImage, uploadFalImage, validateImageBuffer } from "../lib/images.mjs";
import { refundQuotaOnce, reserveQuota, saveJob } from "../lib/quota.mjs";
import { envGet, json, requireSessionSecret } from "../lib/runtime.mjs";

const FAL_ENDPOINT = "https://queue.fal.run/fal-ai/kling-video/v3/standard/image-to-video";

export default async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requireSessionSecret()) return json({ error: "Session signing is not configured." }, 503);

  const falKey = envGet("FAL_KEY");
  if (!falKey) {
    return json({ error: "AI video generation is almost ready — FAL_KEY is not configured yet." }, 503);
  }

  let body = {};
  try {
    const text = await req.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return json({ error: "Invalid JSON body." }, 400);
  }

  if (body.email || body.customerId) {
    return json({ error: "Email or customer ID is not enough to use AI transitions." }, 401);
  }

  const resolved = await resolveRequestAccess(req);
  if (resolved.error) return resolved.error;

  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (prompt.length < 3 || prompt.length > 1000) {
    return json({ error: "Prompt must be between 3 and 1000 characters." }, 400);
  }
  const duration = body.duration === "3" || body.duration === 3 ? "3" : "5";

  const before = decodeDataImage(body.beforeImage);
  const after = decodeDataImage(body.afterImage);
  const beforeCheck = validateImageBuffer(before);
  const afterCheck = validateImageBuffer(after);
  if (!beforeCheck.ok) return json({ error: beforeCheck.error }, 400);
  if (!afterCheck.ok) return json({ error: afterCheck.error }, 400);

  const access = resolved.access;
  const reserved = await reserveQuota(access.ownerId, access.periodStart, access.aiLimit);
  if (!reserved.ok) {
    return json({
      error: "AI transition limit reached for this billing period.",
      aiUsed: reserved.used ?? access.aiLimit,
      aiLimit: access.aiLimit,
      aiRemaining: 0,
    }, reserved.conflict ? 503 : 429);
  }

  let requestId = "";
  try {
    const beforeUrl = await uploadFalImage(falKey, before, "before.jpg");
    const afterUrl = await uploadFalImage(falKey, after, "after.jpg");
    const falRes = await fetch(FAL_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Key ${falKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        start_image_url: beforeUrl,
        end_image_url: afterUrl,
        prompt,
        duration,
        generate_audio: false,
        enable_safety_checker: true,
      }),
    });
    const data = await falRes.json().catch(() => ({}));
    if (!falRes.ok || !data.request_id) {
      await refundReservedWithoutJob(access, reserved);
      const message = data?.detail || data?.error || data?.message || "Unable to start AI transition.";
      return json({ error: typeof message === "string" ? message : "Unable to start AI transition." }, falRes.status >= 400 ? falRes.status : 502);
    }
    requestId = data.request_id;
    await saveJob({
      requestId,
      ownerId: access.ownerId,
      periodStart: access.periodStart,
      limit: access.aiLimit,
      statusUrl: data.status_url,
      responseUrl: data.response_url,
      refunded: false,
      createdAt: Date.now(),
    });
    return json({
      requestId,
      aiUsed: reserved.used,
      aiLimit: access.aiLimit,
      aiRemaining: reserved.remaining,
    });
  } catch {
    if (requestId) await refundQuotaOnce(requestId);
    else await refundReservedWithoutJob(access, reserved);
    return json({ error: "Unable to start AI transition." }, 502);
  }
};

async function refundReservedWithoutJob(access, reserved) {
  const fakeId = `local-${access.ownerId}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  await saveJob({
    requestId: fakeId,
    ownerId: access.ownerId,
    periodStart: access.periodStart,
    limit: access.aiLimit,
    refunded: false,
    createdAt: Date.now(),
  });
  await refundQuotaOnce(fakeId);
  return reserved;
}
