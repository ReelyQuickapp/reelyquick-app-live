import { casJSON, getAuthStore, readJSON } from "./store.mjs";

export function quotaKey(ownerId, periodStart) {
  if (typeof ownerId === "string" && ownerId.startsWith("play/")) {
    return `${ownerId}/${periodStart || "none"}`;
  }
  return `quota/${ownerId}/${periodStart || "none"}`;
}

export function jobKey(requestId) {
  return `job/${requestId}`;
}

export async function readQuota(ownerId, periodStart, limit) {
  const store = await getAuthStore();
  const entry = await readJSON(store, quotaKey(ownerId, periodStart));
  const used = Number(entry?.data?.used || 0);
  return {
    used,
    limit,
    remaining: Math.max(0, limit - used),
  };
}

export async function reserveQuota(ownerId, periodStart, limit) {
  const store = await getAuthStore();
  const key = quotaKey(ownerId, periodStart);
  const result = await casJSON(store, key, (current) => {
    const used = Number(current?.used || 0);
    if (used >= limit) return undefined;
    return { used: used + 1, limit, updatedAt: Date.now() };
  });
  if (result.skipped) {
    const quota = await readQuota(ownerId, periodStart, limit);
    return { ok: false, ...quota };
  }
  if (!result.ok) return { ok: false, conflict: true, limit };
  return {
    ok: true,
    used: result.value.used,
    limit,
    remaining: Math.max(0, limit - result.value.used),
  };
}

export async function refundQuotaOnce(requestId) {
  const store = await getAuthStore();
  const key = jobKey(requestId);
  const jobResult = await casJSON(store, key, (current) => {
    if (!current || current.refunded) return undefined;
    return { ...current, refunded: true, refundedAt: Date.now() };
  });
  if (!jobResult.ok) return { refunded: false };
  const job = jobResult.value;
  const quotaResult = await casJSON(store, quotaKey(job.ownerId, job.periodStart), (current) => {
    const used = Math.max(0, Number(current?.used || 0) - 1);
    return { used, limit: current?.limit || job.limit, updatedAt: Date.now() };
  });
  return { refunded: quotaResult.ok, used: quotaResult.value?.used };
}

export async function saveJob(job) {
  const store = await getAuthStore();
  await store.setJSON(jobKey(job.requestId), job);
}

export async function loadJob(requestId) {
  const store = await getAuthStore();
  const entry = await readJSON(store, jobKey(requestId));
  return entry?.data || null;
}
