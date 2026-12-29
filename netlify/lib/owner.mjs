import { casJSON, getAuthStore, readJSON } from "./store.mjs";
import { randomToken, sha256 } from "./runtime.mjs";

const PAIR_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING = 8;

function pairCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

export async function startPairing(deviceSecret) {
  if (typeof deviceSecret !== "string" || deviceSecret.length < 32) {
    return { status: 400, body: { error: "A private device secret is required." } };
  }
  const store = await getAuthStore();
  const pending = await store.list({ prefix: "pair/" });
  const now = Date.now();
  let active = 0;
  for (const blob of pending.blobs || []) {
    const entry = await readJSON(store, blob.key);
    if (entry?.data?.status === "pending" && entry.data.expiresAt > now) active += 1;
  }
  if (active >= MAX_PENDING) {
    return { status: 429, body: { error: "Too many owner sign-in requests. Try again later." } };
  }

  let code = pairCode();
  for (let i = 0; i < 5; i++) {
    const created = await store.setJSON(`pair/${code}`, {
      secretHash: sha256(deviceSecret),
      status: "pending",
      createdAt: now,
      expiresAt: now + PAIR_TTL_MS,
    }, { onlyIfNew: true });
    if (created.modified) {
      return {
        status: 200,
        body: {
          code,
          expiresAt: now + PAIR_TTL_MS,
          instructions: "On your phone, keep this page open. Read the pairing code to the person approving owner access. This code is not a password.",
        },
      };
    }
    code = pairCode();
  }
  return { status: 503, body: { error: "Unable to start owner pairing." } };
}

export async function pollPairing(deviceSecret, code) {
  if (typeof deviceSecret !== "string" || typeof code !== "string") {
    return { status: 400, body: { error: "Pairing code and device secret are required." } };
  }
  const normalized = code.trim().toUpperCase();
  const store = await getAuthStore();
  const entry = await readJSON(store, `pair/${normalized}`);
  const pair = entry?.data;
  if (!pair || pair.secretHash !== sha256(deviceSecret)) {
    return { status: 404, body: { error: "Pairing request not found." } };
  }
  if (pair.expiresAt < Date.now() || pair.status === "consumed") {
    return { status: 410, body: { error: "This pairing code expired. Start again." } };
  }
  const approval = await readJSON(store, `owner-approve/${normalized}`);
  if (!approval) return { status: 200, body: { status: "pending" } };

  const consumed = await casJSON(store, `pair/${normalized}`, (current) => {
    if (!current || current.status !== "pending") return undefined;
    return { ...current, status: "consumed", consumedAt: Date.now() };
  });
  if (!consumed.ok) return { status: 409, body: { error: "This pairing code was already used." } };
  await store.delete(`owner-approve/${normalized}`);
  return { status: 200, body: { status: "approved" } };
}

export function newDeviceSecret() {
  return randomToken(32);
}
