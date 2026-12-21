const PROD_COOKIE_NAME = "__Secure-cm_pref";
const DEV_COOKIE_NAME = "cm_pref";
const COOKIE_PATH = "/api/session";
const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const COOKIE_VERSION = 1;
const REQUIRED_CSRF_HEADER = "community-map";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function bytesToBase64Url(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(input) {
  if (typeof input !== "string" || !/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function isLocalHttpRequest(request) {
  try {
    const url = new URL(request.url);
    return (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1")
    );
  } catch {
    return false;
  }
}

export function getCookieName(request) {
  return isLocalHttpRequest(request) ? DEV_COOKIE_NAME : PROD_COOKIE_NAME;
}

export function getRememberTtlSeconds(env) {
  const parsed = Number.parseInt(env?.REMEMBER_DEVICE_TTL_SECONDS ?? "", 10);
  if (Number.isFinite(parsed) && parsed >= 60 && parsed <= 60 * 60 * 24 * 90) {
    return parsed;
  }
  return DEFAULT_TTL_SECONDS;
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store, no-cache, must-revalidate, private",
    Pragma: "no-cache",
    Vary: "Origin, Cookie",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(body), { status, headers });
}

export function validateCsrf(request) {
  const expectedOrigin = new URL(request.url).origin;
  const origin = request.headers.get("Origin");
  if (!origin || origin !== expectedOrigin) {
    return { ok: false, error: "Invalid request origin." };
  }

  const requestedWith = request.headers.get("X-Requested-With");
  if (requestedWith !== REQUIRED_CSRF_HEADER) {
    return { ok: false, error: "Missing required security header." };
  }

  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return { ok: false, error: "Cross-site requests are not allowed." };
  }

  return { ok: true };
}

export function parseCookieHeader(cookieHeader) {
  const cookies = new Map();
  if (!cookieHeader) return cookies;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (name) {
      cookies.set(name, value);
    }
  }
  return cookies;
}

async function importHmacKey(secret, usages) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    usages,
  );
}

export async function signRememberCookieValue(payload, secret) {
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const payloadB64 = bytesToBase64Url(payloadBytes);
  const key = await importHmacKey(secret, ["sign"]);
  const sigBuffer = await crypto.subtle.sign("HMAC", key, encoder.encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuffer));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyRememberCookieValue(rawValue, secret) {
  if (typeof rawValue !== "string" || rawValue.length > 1024) {
    return null;
  }
  const dotIdx = rawValue.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== rawValue.lastIndexOf(".")) {
    return null;
  }

  const payloadB64 = rawValue.slice(0, dotIdx);
  const sigB64 = rawValue.slice(dotIdx + 1);
  const sigBytes = base64UrlToBytes(sigB64);
  const payloadBytes = base64UrlToBytes(payloadB64);
  if (!sigBytes || !payloadBytes) {
    return null;
  }

  const key = await importHmacKey(secret, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, sigBytes, encoder.encode(payloadB64));
  if (!valid) {
    return null;
  }

  let parsed;
  try {
    parsed = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    !parsed ||
    parsed.v !== COOKIE_VERSION ||
    parsed.age !== true ||
    parsed.tos !== true ||
    typeof parsed.sid !== "string" ||
    typeof parsed.exp !== "number" ||
    parsed.exp <= nowSeconds
  ) {
    return null;
  }

  return parsed;
}

export function buildSetCookieHeader(request, value, maxAgeSeconds) {
  const name = getCookieName(request);
  const parts = [
    `${name}=${value}`,
    `Path=${COOKIE_PATH}`,
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    "HttpOnly",
    "SameSite=Strict",
  ];
  if (!isLocalHttpRequest(request)) {
    parts.push("Secure");
  }
  return parts.join("; ");
}

export function buildClearCookieHeader(request) {
  return buildSetCookieHeader(request, "", 0);
}

/**
 * Verifies an HS256 Turnstile JWT minted by Supabase's `verify-turnstile` Edge Function.
 * Ensures a caller cannot obtain a signed remember-device cookie without first passing Turnstile.
 */
export async function verifyTurnstileJwt(token, jwtSecret) {
  if (typeof token !== "string" || !jwtSecret) {
    return { ok: false, error: "Invalid session token." };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, error: "Malformed session token." };
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const headerBytes = base64UrlToBytes(headerB64);
  const payloadBytes = base64UrlToBytes(payloadB64);
  const sigBytes = base64UrlToBytes(sigB64);
  if (!headerBytes || !payloadBytes || !sigBytes) {
    return { ok: false, error: "Malformed session token." };
  }

  let header;
  let payload;
  try {
    header = JSON.parse(decoder.decode(headerBytes));
    payload = JSON.parse(decoder.decode(payloadBytes));
  } catch {
    return { ok: false, error: "Invalid token encoding." };
  }

  if (header?.alg !== "HS256") {
    return { ok: false, error: "Unsupported token algorithm." };
  }

  const key = await importHmacKey(jwtSecret, ["verify"]);
  const signingInput = encoder.encode(`${headerB64}.${payloadB64}`);
  const validSig = await crypto.subtle.verify("HMAC", key, sigBytes, signingInput);
  if (!validSig) {
    return { ok: false, error: "Invalid token signature." };
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (
    payload?.turnstile_passed !== true ||
    payload?.role !== "authenticated" ||
    typeof payload?.exp !== "number" ||
    payload.exp <= nowSeconds
  ) {
    return { ok: false, error: "Expired or unauthorized session token." };
  }

  return { ok: true, payload };
}

export function createRememberPayload(ttlSeconds) {
  const iat = Math.floor(Date.now() / 1000);
  return {
    v: COOKIE_VERSION,
    sid: crypto.randomUUID(),
    iat,
    exp: iat + ttlSeconds,
    age: true,
    tos: true,
  };
}
