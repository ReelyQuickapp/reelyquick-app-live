import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export function envGet(name) {
  try {
    if (typeof Netlify !== "undefined" && Netlify?.env?.get) {
      const value = Netlify.env.get(name);
      if (value) return value;
    }
  } catch {
    // Fall through to process.env for local tests.
  }
  return process.env[name];
}

export function json(data, status = 200) {
  return Response.json(data, { status });
}

export function cleanEmail(value) {
  if (typeof value !== "string") return "";
  const email = value.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "";
  return email;
}

export function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

export function requireSessionSecret() {
  const secret = envGet("SESSION_SECRET");
  if (!secret || secret.length < 32) return null;
  return secret;
}

function b64urlJson(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

export function signSession(payload, secret = requireSessionSecret()) {
  if (!secret) return null;
  const body = b64urlJson(payload);
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionToken(token, secret = requireSessionSecret()) {
  if (!secret || typeof token !== "string" || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload || typeof payload !== "object") return null;
    if (!payload.exp || Date.now() > Number(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function readBearer(req) {
  const header = req.headers.get("authorization") || "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

const PRODUCTION_ORIGINS = new Set([
  "https://app.reelyquickapp.com",
  "https://reelyquickapp.com",
  "https://resonant-tulumba-c9a3f4.netlify.app",
]);

export function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== "string") return false;
  let url;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.origin !== origin) return false;
  if (PRODUCTION_ORIGINS.has(origin)) return true;
  if (
    url.protocol === "https:" &&
    url.hostname.endsWith("--resonant-tulumba-c9a3f4.netlify.app")
  ) {
    return true;
  }
  if (url.protocol === "http:" && url.hostname === "localhost") return true;
  return false;
}

export function resolveOrigin(req) {
  const headerOrigin = req.headers.get("origin");
  if (headerOrigin) return isAllowedOrigin(headerOrigin) ? headerOrigin : null;
  try {
    const requestOrigin = new URL(req.url).origin;
    return isAllowedOrigin(requestOrigin) ? requestOrigin : null;
  } catch {
    return null;
  }
}
