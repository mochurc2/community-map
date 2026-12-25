// Edge function: automatically emails pin owners 3 days before their pin is
// scheduled to be deleted, including their magic link and deletion date.
// Invoked daily by pg_cron via pg_net and logs sent emails to public.moderator_emails.

import { Resend } from "https://esm.sh/resend@3.1.0";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.46.1";

const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const CRON_SECRET = (
  Deno.env.get("EXPIRY_REMINDER_SECRET") ??
  Deno.env.get("MAGIC_LINK_WEBHOOK_SECRET") ??
  ""
).trim();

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

if (!RESEND_API_KEY || !SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error(
    "Missing required environment variables (RESEND_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)"
  );
}
if (!SITE_URL) {
  throw new Error("Missing SITE_URL or MAGIC_LINK_SITE_URL");
}
if (!CRON_SECRET) {
  throw new Error("Missing EXPIRY_REMINDER_SECRET or MAGIC_LINK_WEBHOOK_SECRET");
}

const resend = new Resend(RESEND_API_KEY);
const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const THREE_DAYS_MS = 3 * 24 * 60 * 60 * 1000;
const BATCH_LIMIT = 100;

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
const EFFECTIVE_REPLY_TO =
  DEFAULT_REPLY_TO && EMAIL_REGEX.test(DEFAULT_REPLY_TO) ? DEFAULT_REPLY_TO : "";

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function constantTimeEquals(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const len = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < len; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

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

function formatDeletionDate(expiresAt: string): string {
  const ms = Date.parse(expiresAt);
  if (Number.isNaN(ms)) return expiresAt;
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(ms));
}

function buildExpiryReminderEmail(
  nickname: string | null,
  expiresAt: string,
  magicLink: string
): { subject: string; body: string } {
  const cleanNickname = (nickname ?? "").trim();
  const deletionDate = formatDeletionDate(expiresAt);
  const pinRef = cleanNickname
    ? `Your Hair Fetish Map pin "${cleanNickname}"`
    : "Your Hair Fetish Map pin";

  const subject = cleanNickname
    ? `Your Hair Fetish Map pin "${cleanNickname}" is expiring soon`
    : "Your Hair Fetish Map pin is expiring soon";

  const body = [
    "Hi there,",
    "",
    `${pinRef} is scheduled to be deleted on ${deletionDate}.`,
    "",
    'To keep it on the map, use your private edit link to extend the deletion date or select "Never delete":',
    magicLink,
    "",
    "Once deleted, your pin is permanently removed and cannot be restored, though you can create a new one anytime.",
    "",
    "— Hair Fetish Map Moderation",
  ].join("\n");

  return { subject, body };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  const authHeader = req.headers.get("authorization") ?? "";
  if (!constantTimeEquals(authHeader, `Bearer ${CRON_SECRET}`)) {
    return jsonResponse(401, { error: "Unauthorized" });
  }

  let dryRun = false;
  try {
    const text = await req.text();
    if (text.trim()) {
      const payload = JSON.parse(text);
      dryRun = Boolean(payload?.dryRun);
    }
  } catch {
    return jsonResponse(400, { error: "Invalid JSON body" });
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs + THREE_DAYS_MS).toISOString();

  // Fetch non-banned, non-rejected pins expiring within the next 3 days
  const { data: candidatePins, error: pinsError } = await supabaseAdmin
    .from("pins")
    .select("id, nickname, expires_at, expiry_reminder_sent_for, status")
    .eq("never_delete", false)
    .in("status", ["approved", "pending"])
    .gt("expires_at", nowIso)
    .lte("expires_at", cutoffIso)
    .order("expires_at", { ascending: true })
    .limit(BATCH_LIMIT);

  if (pinsError) {
    console.error("Failed to query expiring pins:", pinsError);
    return jsonResponse(500, { error: "Failed to query expiring pins" });
  }

  const eligiblePins = (candidatePins ?? []).filter((pin) => {
    if (!pin.expires_at) return false;
    if (!pin.expiry_reminder_sent_for) return true;
    return Date.parse(pin.expiry_reminder_sent_for) !== Date.parse(pin.expires_at);
  });

  if (eligiblePins.length === 0) {
    return jsonResponse(200, {
      ok: true,
      dryRun,
      checked: candidatePins?.length ?? 0,
      eligible: 0,
      sent: 0,
      skipped: 0,
      failed: 0,
    });
  }

  const pinIds = eligiblePins.map((p) => p.id);
  const { data: secretRows, error: secretsError } = await supabaseAdmin
    .from("pin_owner_secrets")
    .select("pin_id, secret_token, admin_email")
    .in("pin_id", pinIds);

  if (secretsError) {
    console.error("Failed to load pin owner secrets:", secretsError);
    return jsonResponse(500, { error: "Failed to load pin owner secrets" });
  }

  const secretsByPinId = new Map<
    string,
    { pin_id: string; secret_token: string; admin_email: string }
  >();
  for (const row of secretRows ?? []) {
    secretsByPinId.set(row.pin_id, row);
  }

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  const errors: Array<{ pinId: string; error: string }> = [];
  const dryRunPins: Array<{ pinId: string; to: string; expiresAt: string }> = [];

  for (let i = 0; i < eligiblePins.length; i += 1) {
    const pin = eligiblePins[i];
    const secret = secretsByPinId.get(pin.id);
    const adminEmail = (secret?.admin_email ?? "").trim();
    const secretToken = (secret?.secret_token ?? "").trim();

    if (!adminEmail || !EMAIL_REGEX.test(adminEmail) || !secretToken) {
      skipped += 1;
      continue;
    }

    if (dryRun) {
      dryRunPins.push({ pinId: pin.id, to: adminEmail, expiresAt: pin.expires_at });
      continue;
    }

    // Optimistically claim this pin (compare-and-swap) so concurrent invocations cannot double-send
    const claimQuery = supabaseAdmin
      .from("pins")
      .update({ expiry_reminder_sent_for: pin.expires_at })
      .eq("id", pin.id)
      .eq("expires_at", pin.expires_at);

    const { data: claimedRows, error: claimError } =
      pin.expiry_reminder_sent_for === null
        ? await claimQuery.is("expiry_reminder_sent_for", null).select("id")
        : await claimQuery
            .eq("expiry_reminder_sent_for", pin.expiry_reminder_sent_for)
            .select("id");

    if (claimError) {
      console.error(`Failed to claim pin ${pin.id}:`, claimError);
      failed += 1;
      errors.push({ pinId: pin.id, error: claimError.message });
      continue;
    }

    if (!claimedRows || claimedRows.length === 0) {
      skipped += 1;
      continue;
    }

    const magicLink = `${SITE_URL}/edit-pin?id=${encodeURIComponent(pin.id)}&token=${encodeURIComponent(secretToken)}`;
    const { subject, body } = buildExpiryReminderEmail(pin.nickname, pin.expires_at, magicLink);
    const htmlBody = formatBodyAsHtml(body);

    let resendEmailId: string | null = null;
    try {
      const { data, error } = await resend.emails.send({
        from: RESOLVED_FROM_EMAIL,
        to: [adminEmail],
        subject,
        text: body,
        html: htmlBody,
        ...(EFFECTIVE_REPLY_TO ? { reply_to: EFFECTIVE_REPLY_TO } : {}),
      });

      if (error) {
        throw new Error(error.message || "Resend API error");
      }
      resendEmailId = data?.id ?? null;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to send email";
      console.error(`Failed to send expiry reminder for pin ${pin.id}:`, err);
      failed += 1;
      errors.push({ pinId: pin.id, error: message });

      // Revert claim so the next scheduled run can retry
      await supabaseAdmin
        .from("pins")
        .update({ expiry_reminder_sent_for: pin.expiry_reminder_sent_for })
        .eq("id", pin.id)
        .eq("expiry_reminder_sent_for", pin.expires_at);
      continue;
    }

    sent += 1;

    // Log outbound reminder to moderator_emails so replies thread cleanly
    const rowId = crypto.randomUUID();
    const { error: logError } = await supabaseAdmin.from("moderator_emails").insert({
      id: rowId,
      thread_id: rowId,
      direction: "outbound",
      status: "resolved",
      from_email: RESOLVED_FROM_EMAIL,
      to_email: adminEmail,
      reply_to: EFFECTIVE_REPLY_TO || null,
      subject,
      text_body: body,
      resend_email_id: resendEmailId,
      pin_id: pin.id,
      sent_by: null,
    });

    if (logError) {
      console.error(`Sent reminder for pin ${pin.id}, but failed to log email:`, logError);
    }

    // Gentle pacing to stay well within Resend rate limits
    if (i < eligiblePins.length - 1) {
      await sleep(250);
    }
  }

  return jsonResponse(200, {
    ok: true,
    dryRun,
    checked: candidatePins?.length ?? 0,
    eligible: eligiblePins.length,
    sent,
    skipped,
    failed,
    ...(dryRun ? { dryRunPins } : {}),
    ...(errors.length > 0 ? { errors } : {}),
  });
});
