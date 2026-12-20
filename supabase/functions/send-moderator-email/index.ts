// Edge function: allows authenticated moderators (verified against public.moderators)
// to send emails via Resend from the Moderation Console and always logs outbound emails
// to public.moderator_emails.

import { Resend } from "https://esm.sh/resend@3.1.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.46.1";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

const EXPLICIT_FROM = (Deno.env.get("MODERATOR_FROM_EMAIL") ?? "").trim();
const FALLBACK_FROM = (
  Deno.env.get("MAGIC_LINK_FROM_EMAIL") ??
  Deno.env.get("MAIL_FROM") ??
  ""
).trim();
const DEFAULT_REPLY_TO = (Deno.env.get("MODERATOR_REPLY_TO") ?? "").trim();
const SITE_URL = (
  Deno.env.get("SITE_URL") ??
  Deno.env.get("MAGIC_LINK_SITE_URL") ??
  ""
)
  .trim()
  .replace(/\/$/, "");
const RESEND_WEBHOOK_SECRET = (Deno.env.get("RESEND_WEBHOOK_SECRET") ?? "").trim();

const ALLOWED_ORIGINS = (
  Deno.env.get("MODERATION_ALLOWED_ORIGINS") ??
  Deno.env.get("ALLOWED_ORIGINS") ??
  ""
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

if (!RESEND_API_KEY || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error(
    "Missing required environment variables (RESEND_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)"
  );
}

const resend = new Resend(RESEND_API_KEY);
const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEBHOOK_URL = `${SUPABASE_URL.replace(/\/$/, "")}/functions/v1/receive-moderator-email`;

function resolveFromEmail(): string {
  if (EXPLICIT_FROM) return EXPLICIT_FROM;
  if (!FALLBACK_FROM) {
    return "Community Map Moderator <noreply@example.com>";
  }
  const angleMatch = FALLBACK_FROM.match(/^([^<]*)<([^>]+)>$/);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^["']|["']$/g, "");
    const emailAddr = angleMatch[2].trim();
    if (!rawName) return `Moderator <${emailAddr}>`;
    if (/moderator/i.test(rawName)) return `${rawName} <${emailAddr}>`;
    return `${rawName} Moderator <${emailAddr}>`;
  }
  if (EMAIL_REGEX.test(FALLBACK_FROM)) {
    return `Moderator <${FALLBACK_FROM}>`;
  }
  return FALLBACK_FROM;
}

const RESOLVED_FROM_EMAIL = resolveFromEmail();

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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatBodyAsHtml(plainText: string): string {
  const normalized = plainText.replace(/\r\n/g, "\n").trim();
  const paragraphs = normalized.split(/\n{2,}/);

  const linkifyLine = (escapedLine: string): string =>
    escapedLine.replace(/https?:\/\/[^\s<>"']+/gi, (rawUrl) => {
      let url = rawUrl;
      let trailing = "";
      while (/[.,;:!?)]$/.test(url)) {
        trailing = url.slice(-1) + trailing;
        url = url.slice(0, -1);
      }
      if (!url) return rawUrl;
      return `<a href="${url}" style="color:#2563eb;word-break:break-all;">${url}</a>${trailing}`;
    });

  const htmlParagraphs = paragraphs
    .map((para) => {
      const lines = para
        .split("\n")
        .map((line) => linkifyLine(escapeHtml(line)))
        .join("<br />");
      return `<p style="margin:0 0 14px;line-height:1.55;">${lines}</p>`;
    })
    .join("");

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;font-size:15px;max-width:600px;margin:0 auto;padding:16px 4px;">
      ${htmlParagraphs}
      <hr style="border:none;border-top:1px solid #e5e7eb;margin:20px 0 12px;" />
      <p style="margin:0;color:#6b7280;font-size:12px;">Sent by the site moderation team.</p>
    </div>
  `.trim();
}

function normalizeOptionalUuid(value: unknown): string | null {
  const s = String(value ?? "").trim();
  return UUID_REGEX.test(s) ? s : null;
}

function sanitizeHeaderValue(value: unknown, maxLen = 500): string {
  return String(value ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, maxLen);
}

function buildMergedReferences(existingRefs: string, inReplyTo: string): string {
  const tokens = existingRefs
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (inReplyTo && !tokens.includes(inReplyTo)) {
    tokens.push(inReplyTo);
  }
  return tokens.join(" ").slice(0, 1500);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: {
        ...getCorsHeaders(req),
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      },
    });
  }

  if (req.method !== "POST") {
    return jsonResponse(req, 405, { error: "Method not allowed" });
  }

  // Verify Supabase Auth JWT
  const authHeader = req.headers.get("authorization") ?? "";
  const tokenMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  const accessToken = tokenMatch?.[1]?.trim() ?? "";

  if (!accessToken) {
    return jsonResponse(req, 401, { error: "Missing authorization token" });
  }

  const {
    data: { user },
    error: userError,
  } = await supabaseAdmin.auth.getUser(accessToken);

  if (userError || !user) {
    return jsonResponse(req, 401, { error: "Invalid or expired session" });
  }

  // Verify user is listed in public.moderators
  const { data: modRow, error: modError } = await supabaseAdmin
    .from("moderators")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (modError) {
    console.error("Moderator lookup failed:", modError);
    return jsonResponse(req, 500, { error: "Failed to verify moderator permissions" });
  }

  if (!modRow) {
    return jsonResponse(req, 403, { error: "Moderator permissions required" });
  }

  // Parse request JSON
  let payload: {
    action?: string;
    to?: string;
    subject?: string;
    body?: string;
    replyTo?: string;
    pinId?: string | null;
    parentMessageId?: string | null;
    threadId?: string | null;
    inReplyTo?: string | null;
    references?: string | null;
  };
  try {
    payload = await req.json();
  } catch {
    return jsonResponse(req, 400, { error: "Invalid JSON body" });
  }

  if (payload?.action === "config") {
    return jsonResponse(req, 200, {
      ok: true,
      from: RESOLVED_FROM_EMAIL,
      defaultReplyTo: DEFAULT_REPLY_TO || null,
      siteUrl: SITE_URL || null,
      inboundConfigured: Boolean(RESEND_WEBHOOK_SECRET),
      webhookUrl: WEBHOOK_URL,
    });
  }

  const to = String(payload?.to ?? "").trim();
  const subject = String(payload?.subject ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const body = String(payload?.body ?? "").trim();
  const requestedReplyTo = String(payload?.replyTo ?? "").trim();

  if (!to || to.length > 254 || !EMAIL_REGEX.test(to)) {
    return jsonResponse(req, 400, { error: "A valid recipient email address is required" });
  }

  if (!subject || subject.length > 200) {
    return jsonResponse(req, 400, {
      error: "Subject is required and must be 200 characters or fewer",
    });
  }

  if (!body || body.length > 10000) {
    return jsonResponse(req, 400, {
      error: "Message body is required and must be 10,000 characters or fewer",
    });
  }

  let effectiveReplyTo = "";
  if (requestedReplyTo) {
    if (requestedReplyTo.length > 254 || !EMAIL_REGEX.test(requestedReplyTo)) {
      return jsonResponse(req, 400, { error: "Reply-To must be a valid email address" });
    }
    effectiveReplyTo = requestedReplyTo;
  } else if (DEFAULT_REPLY_TO && EMAIL_REGEX.test(DEFAULT_REPLY_TO)) {
    effectiveReplyTo = DEFAULT_REPLY_TO;
  }

  const pinId = normalizeOptionalUuid(payload?.pinId);
  const parentMessageId = normalizeOptionalUuid(payload?.parentMessageId);
  const validThreadId = normalizeOptionalUuid(payload?.threadId);
  const cleanInReplyTo = sanitizeHeaderValue(payload?.inReplyTo, 500);
  const cleanExistingRefs = sanitizeHeaderValue(payload?.references, 1200);
  const mergedReferences = cleanInReplyTo
    ? buildMergedReferences(cleanExistingRefs, cleanInReplyTo)
    : cleanExistingRefs;

  const htmlBody = formatBodyAsHtml(body);

  let resendEmailId: string | null = null;
  try {
    const { data, error } = await resend.emails.send({
      from: RESOLVED_FROM_EMAIL,
      to: [to],
      subject,
      text: body,
      html: htmlBody,
      ...(effectiveReplyTo ? { reply_to: effectiveReplyTo } : {}),
      ...(cleanInReplyTo
        ? {
            headers: {
              "In-Reply-To": cleanInReplyTo,
              ...(mergedReferences ? { References: mergedReferences } : {}),
            },
          }
        : {}),
    });

    if (error) {
      console.error("Resend API error:", error);
      return jsonResponse(req, 502, {
        error: error.message || "Failed to send email via Resend",
      });
    }

    resendEmailId = data?.id ?? null;
  } catch (err) {
    console.error("Resend request failed:", err);
    return jsonResponse(req, 502, { error: "Failed to send email via Resend" });
  }

  // Always log outbound moderator emails server-side
  const rowId = crypto.randomUUID();
  const effectiveThreadId = validThreadId || rowId;

  const { error: insertError } = await supabaseAdmin.from("moderator_emails").insert({
    id: rowId,
    thread_id: effectiveThreadId,
    direction: "outbound",
    status: "resolved",
    from_email: RESOLVED_FROM_EMAIL,
    to_email: to,
    reply_to: effectiveReplyTo || null,
    subject,
    text_body: body,
    resend_email_id: resendEmailId,
    in_reply_to: cleanInReplyTo || null,
    references_header: mergedReferences || null,
    pin_id: pinId,
    parent_message_id: parentMessageId,
    sent_by: user.id,
  });

  if (insertError) {
    console.error("Failed to log outbound email to moderator_emails:", insertError);
  }

  return jsonResponse(req, 200, {
    ok: true,
    id: resendEmailId,
    recordId: rowId,
    threadId: effectiveThreadId,
    from: RESOLVED_FROM_EMAIL,
    to,
    logged: !insertError,
    ...(insertError ? { logError: insertError.message } : {}),
  });
});
