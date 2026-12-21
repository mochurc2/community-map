import {
  buildClearCookieHeader,
  jsonResponse,
  validateCsrf,
} from "../../../server/sessionCookie.js";

export async function onRequestPost({ request }) {
  const csrf = validateCsrf(request);
  if (!csrf.ok) {
    return jsonResponse({ error: csrf.error }, 403);
  }

  return jsonResponse(
    { remembered: false },
    200,
    { "Set-Cookie": buildClearCookieHeader(request) },
  );
}
