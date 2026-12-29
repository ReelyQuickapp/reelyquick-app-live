import { resolveRequestAccess } from "../lib/access.mjs";
import { loadJob, refundQuotaOnce } from "../lib/quota.mjs";
import { envGet, json, requireSessionSecret } from "../lib/runtime.mjs";

export default async (req) => {
  if (req.method !== "GET" && req.method !== "POST") return json({ error: "Method not allowed." }, 405);
  if (!requireSessionSecret()) return json({ error: "Session signing is not configured." }, 503);

  const falKey = envGet("FAL_KEY");
  if (!falKey) {
    return json({ error: "AI video generation is almost ready — FAL_KEY is not configured yet." }, 503);
  }

  const resolved = await resolveRequestAccess(req);
  if (resolved.error) return resolved.error;

  let requestId = "";
  if (req.method === "GET") {
    requestId = new URL(req.url).searchParams.get("requestId") || "";
  } else {
    try {
      const text = await req.text();
      const body = text ? JSON.parse(text) : {};
      if (body.statusUrl || body.responseUrl) {
        return json({ error: "Status lookups only accept your own request ID." }, 400);
      }
      requestId = typeof body.requestId === "string" ? body.requestId : "";
    } catch {
      return json({ error: "Invalid JSON body." }, 400);
    }
  }

  if (!/^[A-Za-z0-9_-]{8,80}$/.test(requestId)) {
    return json({ error: "Invalid requestId." }, 400);
  }

  const job = await loadJob(requestId);
  if (!job || job.ownerId !== resolved.access.ownerId) {
    return json({ error: "AI job not found." }, 404);
  }

  try {
    const statusRes = await fetch(job.statusUrl, {
      headers: { Authorization: `Key ${falKey}` },
    });
    const data = await statusRes.json().catch(() => ({}));
    if (!statusRes.ok) {
      return json({ error: "Unable to check AI transition status." }, statusRes.status >= 400 ? statusRes.status : 502);
    }

    if (data.status === "COMPLETED") {
      const resultRes = await fetch(job.responseUrl, {
        headers: { Authorization: `Key ${falKey}` },
      });
      const result = await resultRes.json().catch(() => ({}));
      const videoUrl = result?.video?.url || result?.data?.video?.url || null;
      if (!resultRes.ok || !videoUrl) {
        await refundQuotaOnce(requestId);
        return json({ status: "FAILED", videoUrl: null, error: "AI transition failed." });
      }
      return json({ status: "COMPLETED", videoUrl, error: null });
    }

    if (data.status === "FAILED" || data.status === "ERROR") {
      await refundQuotaOnce(requestId);
      return json({ status: "FAILED", error: "AI transition failed." });
    }

    return json({
      status: data.status || "UNKNOWN",
      queuePosition: data.queue_position ?? null,
    });
  } catch {
    return json({ error: "Unable to check AI transition status." }, 502);
  }
};
