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

function pairInstructions() {
  return "Send this code, then come back to this page. You can leave to message it. Owner access unlocks when you return.";
}

async function findPairingForSecret(store, secretHash) {
  const listed = await store.list({ prefix: "pair/" });
  const now = Date.now();
  let pending = null;
  let approved = null;
  for (const blob of listed.blobs || []) {
    const entry = await readJSON(store, blob.key);
    const pair = entry?.data;
    if (!pair || pair.secretHash !== secretHash) continue;
    if (pair.status === "consumed" || Number(pair.expiresAt) <= now) continue;
    const code = blob.key.slice("pair/".length);
    const approval = await readJSON(store, `owner-approve/${code}`);
    if (approval) approved = { code, pair };
    else if (!pending || Number(pair.createdAt) > Number(pending.pair.createdAt)) pending = { code, pair };
  }
  return { approved, pending };
}

export async function startPairing(deviceSecret) {
  if (typeof deviceSecret !== "string" || deviceSecret.length < 32) {
    return { status: 400, body: { error: "A private device secret is required." } };
  }
  const store = await getAuthStore();
  const secretHash = sha256(deviceSecret);
  const existing = await findPairingForSecret(store, secretHash);
  if (existing.approved) {
    return {
      status: 200,
      body: {
        code: existing.approved.code,
        expiresAt: existing.approved.pair.expiresAt,
        status: "approved",
        instructions: "Approval found. Unlocking owner access on this device.",
      },
    };
  }
  if (existing.pending) {
    return {
      status: 200,
      body: {
        code: existing.pending.code,
        expiresAt: existing.pending.pair.expiresAt,
        status: "pending",
        instructions: pairInstructions(),
      },
    };
  }

  const listed = await store.list({ prefix: "pair/" });
  const now = Date.now();
  let active = 0;
  for (const blob of listed.blobs || []) {
    const entry = await readJSON(store, blob.key);
    if (entry?.data?.status === "pending" && entry.data.expiresAt > now) active += 1;
  }
  if (active >= MAX_PENDING) {
    return { status: 429, body: { error: "Too many owner sign-in requests. Try again later." } };
  }

  let code = pairCode();
  for (let i = 0; i < 5; i++) {
    const created = await store.setJSON(`pair/${code}`, {
      secretHash,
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
          status: "pending",
          instructions: pairInstructions(),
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
  if (!approval) return { status: 200, body: { status: "pending", expiresAt: pair.expiresAt } };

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
