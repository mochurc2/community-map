// Edge function: verifies Cloudflare Turnstile tokens, enforces a lightweight
// rate limit, and mints a short-lived JWT that carries the `turnstile_passed`
// claim used by the database policies in `turnstile_policies.sql`.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.46.1";
import { create } from "https://deno.land/x/djwt@v3.0.2/mod.ts";

// --- ENVIRONMENT VARIABLES ---

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const TURNSTILE_SECRET_KEY = Deno.env.get("TURNSTILE_SECRET_KEY") ?? "";

// SINGLE JWT SECRET: Use one secret for both dev and prod flows.
// Prefer TURNSTILE_JWT_SECRET; keep the legacy TURNSTILE_SUPABASE_JWT_SECRET, and fall back to the project JWT secret.
const JWT_SECRET =
  Deno.env.get("TURNSTILE_JWT_SECRET") ??
  Deno.env.get("TURNSTILE_SUPABASE_JWT_SECRET") ??
  Deno.env.get("SUPABASE_JWT_SECRET") ?? // auto-provided by Supabase, not a custom secret
  "";

const RATE_LIMIT_WINDOW = parseInt(
  Deno.env.get("TURNSTILE_RATE_WINDOW_SECONDS") ?? "60",
  10
) || 60;
const RATE_LIMIT_MAX = parseInt(
  Deno.env.get("TURNSTILE_RATE_LIMIT") ?? "5",
  10
) || 5;
const SESSION_TTL_SECONDS = parseInt(
  Deno.env.get("TURNSTILE_SESSION_TTL_SECONDS") ?? "900",
  10
) || 900;

const ALLOWED_HOSTNAMES = (Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const ALLOWED_ORIGINS = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Validate that required env vars are present
if (!SUPABASE_URL || !SERVICE_ROLE_KEY || !JWT_SECRET || !TURNSTILE_SECRET_KEY) {
  throw new Error(
    "Missing required environment variables (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TURNSTILE_JWT_SECRET, TURNSTILE_SECRET_KEY)"
  );
}

// Initialize Supabase Admin Client
const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

// CORS Headers
const getCorsHeaders = (req: Request) => {
  const requestOrigin = req.headers.get("origin") ?? "";
  let allowOrigin = "*";
  if (ALLOWED_ORIGINS.length > 0) {
    allowOrigin = ALLOWED_ORIGINS.includes(requestOrigin)
      ? requestOrigin
      : ALLOWED_ORIGINS[0];
  }
  return {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    ...(ALLOWED_ORIGINS.length > 0 ? { Vary: "Origin" } : {}),
  };
};

// Helper: JSON Response Builder
const jsonResponse = (
  req: Request,
  status: number,
  payload: Record<string, unknown>
) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...getCorsHeaders(req),
    },
  });

const IPV4_REGEX =
  /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_REGEX = /^[0-9a-fA-F:]{2,39}$/;

function extractClientIp(req: Request): string | null {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  const realIp = req.headers.get("x-real-ip")?.trim();
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const candidate = cfIp || realIp || forwarded || "";
  if (!candidate) return null;
  if (IPV4_REGEX.test(candidate) || (candidate.includes(":") && IPV6_REGEX.test(candidate))) {
    return candidate;
  }
  return null;
}

// Helper: Verify Turnstile Token with Cloudflare
async function verifyTurnstileToken(token: string, ip: string | null) {
  const body = new URLSearchParams({
    secret: TURNSTILE_SECRET_KEY,
    response: token,
  });
  if (ip) body.append("remoteip", ip);

  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body,
  });

  if (!res.ok) {
    throw new Error(`Turnstile verification failed with status ${res.status}`);
  }
  return (await res.json()) as {
    success: boolean;
    "error-codes"?: string[];
    challenge_ts?: string;
    hostname?: string;
  };
}

// Helper: Generate IP-based Rate Limit Key (prevents client-side fingerprint rotation bypass)
const rateLimitKeyForIp = (ip: string | null) => `ip:${ip || "unknown"}`;

// --- MAIN REQUEST HANDLER ---
Deno.serve(async (req) => {
  // 1. Handle CORS Preflight Requests
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        ...getCorsHeaders(req),
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      },
    });
  }

  // 2. Allow only POST requests
  if (req.method !== "POST") {
    return jsonResponse(req, 405, { error: "Method not allowed" });
  }

  // 3. SECRET SELECTION LOGIC
  // We now use a single JWT secret for all environments; incoming API key no longer switches secrets.

  // 4. Parse Request Body
  let body: { token?: string; fingerprint?: string } = {};
  try {
    body = await req.json();
  } catch {
    return jsonResponse(req, 400, { error: "Invalid JSON body" });
  }

  const token = body.token?.trim();
  if (!token) {
    return jsonResponse(req, 400, { error: "token is required" });
  }

  const fingerprint = (body.fingerprint || "").slice(0, 128);
  const ip = extractClientIp(req);

  // 5. Check Rate Limits (RPC call)
  const rateKey = rateLimitKeyForIp(ip);
  const { data: allowed, error: rateError } = await supabaseAdmin.rpc(
    "bump_turnstile_limit",
    {
      p_key: rateKey,
      p_window_seconds: RATE_LIMIT_WINDOW,
      p_limit: RATE_LIMIT_MAX,
    }
  );

  if (rateError) {
    console.error("Rate limit RPC error:", rateError);
    return jsonResponse(req, 500, { error: "Rate limit check failed" });
  }
  if (allowed === false) {
    return jsonResponse(req, 429, { error: "Too many attempts, try again later" });
  }

  // 6. Verify Turnstile Token
  try {
    const result = await verifyTurnstileToken(token, ip);
    if (!result.success) {
      return jsonResponse(req, 401, {
        error: "Turnstile verification failed",
        codes: result["error-codes"] ?? [],
      });
    }
    if (ALLOWED_HOSTNAMES.length > 0) {
      const host = (result.hostname ?? "").toLowerCase();
      if (!host || !ALLOWED_HOSTNAMES.includes(host)) {
        return jsonResponse(req, 401, {
          error: "Turnstile hostname mismatch",
        });
      }
    }
  } catch (err) {
    console.error(err);
    return jsonResponse(req, 502, { error: "Unable to verify Turnstile token" });
  }

  // 7. Prepare JWT Payload
  const sessionId = crypto.randomUUID();
  const issuedAt = Math.floor(Date.now() / 1000);
  const expiresAt = issuedAt + SESSION_TTL_SECONDS;

  const payload = {
    aud: "authenticated",
    sub: sessionId,
    role: "authenticated",
    turnstile_passed: true,
    exp: expiresAt,
    iat: issuedAt,
    session_id: sessionId,
    fingerprint,
  };

  // 8. Sign JWT with the single secret
  let signedToken: string;
  try {
    // Import the single JWT secret
    const jwtKey = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(JWT_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"]
    );

    const header: Record<string, unknown> = { alg: "HS256", typ: "JWT" };

    signedToken = await create(header, payload, jwtKey);
  } catch (err) {
    console.error("JWT creation failed:", err);
    return jsonResponse(req, 500, { error: "Internal token error" });
  }

  // 9. Log Session (RPC call)
  const { error: recordError } = await supabaseAdmin.rpc(
    "record_turnstile_session",
    {
      p_session_id: sessionId,
      p_fingerprint: fingerprint || null,
      p_ip: ip,
      p_ttl_seconds: SESSION_TTL_SECONDS,
    }
  );
  if (recordError) {
    console.error("Session logging failed:", recordError);
    // Continue anyway; logging failure should not block client.
  }

  // 10. Return Success
  return jsonResponse(req, 200, {
    token: signedToken,
    expires_in: SESSION_TTL_SECONDS,
    session_id: sessionId,
  });
});
