import {
  buildClearCookieHeader,
  buildSetCookieHeader,
  createRememberPayload,
  getCookieName,
  getRememberTtlSeconds,
  jsonResponse,
  parseCookieHeader,
  signRememberCookieValue,
  validateCsrf,
  verifyRememberCookieValue,
  verifyTurnstileJwt,
} from "../../../server/sessionCookie.js";

export async function onRequestGet({ request, env }) {
  const cookieSecret = env?.REMEMBER_COOKIE_SECRET;
  if (!cookieSecret) {
    return jsonResponse({ remembered: false, configured: false }, 200);
  }

  const cookies = parseCookieHeader(request.headers.get("Cookie"));
  const rawCookie = cookies.get(getCookieName(request));
  if (!rawCookie) {
    return jsonResponse({ remembered: false, configured: true }, 200);
  }

  const verified = await verifyRememberCookieValue(rawCookie, cookieSecret);
  if (!verified) {
    return jsonResponse(
      { remembered: false, configured: true },
      200,
      { "Set-Cookie": buildClearCookieHeader(request) },
    );
  }

  return jsonResponse({
    remembered: true,
    configured: true,
    expiresAt: verified.exp * 1000,
  });
}

export async function onRequestPost({ request, env }) {
  const csrf = validateCsrf(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, 403);
  }

  const cookieSecret = env?.REMEMBER_COOKIE_SECRET;
  const turnstileJwtSecret = env?.TURNSTILE_JWT_SECRET;
  if (!cookieSecret || !turnstileJwtSecret) {
    return jsonResponse(
      { error: "Remember-device cookie is not configured on this deployment." },
      503,
    );
  }

  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.toLowerCase().includes("application/json")) {
    return jsonResponse({ error: "Content-Type must be application/json." }, 415);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body." }, 400);
  }

  if (body?.ageConfirmed !== true || body?.policyConfirmed !== true) {
    return jsonResponse(
      { error: "Age and policy confirmation are required to remember this device." },
      400,
    );
  }

  const jwtCheck = await verifyTurnstileJwt(body?.token, turnstileJwtSecret);
  if (!jwtCheck.ok) {
    return jsonResponse({ error: jwtCheck.error }, 401);
  }

  const ttlSeconds = getRememberTtlSeconds(env);
  const payload = createRememberPayload(ttlSeconds);
  const signedValue = await signRememberCookieValue(payload, cookieSecret);

  return jsonResponse(
    {
      remembered: true,
      expiresAt: payload.exp * 1000,
    },
    200,
    { "Set-Cookie": buildSetCookieHeader(request, signedValue, ttlSeconds) },
  );
}
