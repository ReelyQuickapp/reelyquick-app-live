import { envGet, json } from "../lib/pro-billing.mjs";

const FAL_PREFIX = "https://queue.fal.run/fal-ai/kling-video/";
const MODEL_PATH = "https://queue.fal.run/fal-ai/kling-video/v3/standard/image-to-video/requests";

function isSafeFalUrl(value) {
  return typeof value === "string" && value.startsWith(FAL_PREFIX);
}

function urlsFromRequestId(requestId) {
  if (typeof requestId !== "string" || !/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) return null;
  return {
    statusUrl: `${MODEL_PATH}/${encodeURIComponent(requestId)}/status`,
    responseUrl: `${MODEL_PATH}/${encodeURIComponent(requestId)}`,
  };
}

export default async (req) => {
  if (req.method !== "GET" && req.method !== "POST") {
    return json({ error: "Method not allowed." }, 405);
  }

  const falKey = envGet("FAL_KEY");
  if (!falKey) {
    return json({ error: "AI video generation is almost ready — FAL_KEY is not configured yet." }, 503);
  }

  let statusUrl = "";
  let responseUrl = "";
  let requestId = "";

  if (req.method === "GET") {
    const url = new URL(req.url);
    statusUrl = url.searchParams.get("statusUrl") || "";
    responseUrl = url.searchParams.get("responseUrl") || "";
    requestId = url.searchParams.get("requestId") || "";
  } else {
    try {
      const text = await req.text();
      const body = text ? JSON.parse(text) : {};
      statusUrl = typeof body.statusUrl === "string" ? body.statusUrl : "";
      responseUrl = typeof body.responseUrl === "string" ? body.responseUrl : "";
      requestId = typeof body.requestId === "string" ? body.requestId : "";
    } catch {
      return json({ error: "Invalid JSON body." }, 400);
    }
  }

  if ((!statusUrl || !responseUrl) && requestId) {
    const built = urlsFromRequestId(requestId);
    if (!built) return json({ error: "Invalid requestId." }, 400);
    statusUrl = statusUrl || built.statusUrl;
    responseUrl = responseUrl || built.responseUrl;
  }

  if (!isSafeFalUrl(statusUrl) || !isSafeFalUrl(responseUrl)) {
    return json({ error: "Invalid fal.ai status or response URL." }, 400);
  }

  try {
    const statusRes = await fetch(statusUrl, {
      headers: { Authorization: `Key ${falKey}` },
    });
    const data = await statusRes.json().catch(() => ({}));
    if (!statusRes.ok) {
      return json({ error: data?.detail || data?.error || "Unable to check AI transition status." }, statusRes.status >= 400 ? statusRes.status : 502);
    }

    if (data.status === "COMPLETED") {
      const resultRes = await fetch(responseUrl, {
        headers: { Authorization: `Key ${falKey}` },
      });
      const result = await resultRes.json().catch(() => ({}));
      return json({
        status: "COMPLETED",
        videoUrl: result?.video?.url || result?.data?.video?.url || null,
        error: result?.error || (!resultRes.ok ? "Unable to fetch AI transition result." : null),
      });
    }

    return json({
      status: data.status || "UNKNOWN",
      queuePosition: data.queue_position ?? null,
    });
  } catch {
    return json({ error: "Unable to check AI transition status." }, 502);
  }
};
