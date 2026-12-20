// Edge function: receives Resend webhooks (email.received, email.sent),
// verifies Svix HMAC-SHA256 signatures, fetches full received email content from
// Resend's Receiving API, and stores threaded replies in public.moderator_emails.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.46.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const RESEND_API_KEY = (Deno.env.get("RESEND_API_KEY") ?? "").trim();
const RESEND_WEBHOOK_SECRET = (Deno.env.get("RESEND_WEBHOOK_SECRET") ?? "").trim();

if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
  throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY");
}

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const MAX_TIMESTAMP_DRIFT_SECONDS = 300;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

function decodeBase64ToBytes(base64Str: string): Uint8Array {
  const binString = atob(base64Str);
  const bytes = new Uint8Array(binString.length);
  for (let i = 0; i < binString.length; i += 1) {
    bytes[i] = binString.charCodeAt(i);
  }
  return bytes;
}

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

async function verifySvixSignature(
  rawBody: string,
  svixId: string,
  svixTimestamp: string,
  svixSignature: string,
  secret: string
): Promise<{ valid: boolean; reason?: string }> {
  const tsNum = Number.parseInt(svixTimestamp, 10);
  if (!Number.isFinite(tsNum)) {
    return { valid: false, reason: "Invalid svix-timestamp" };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > MAX_TIMESTAMP_DRIFT_SECONDS) {
    return { valid: false, reason: "Timestamp outside tolerance window" };
  }

  let secretBytes: Uint8Array;
  try {
    secretBytes = decodeBase64ToBytes(secret.replace(/^whsec_/, ""));
  } catch {
    return { valid: false, reason: "Invalid webhook secret format" };
  }

  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    secretBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );

  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const sigBuffer = await crypto.subtle.sign(
    "HMAC",
    cryptoKey,
    new TextEncoder().encode(signedContent)
  );
  const computedSig = btoa(String.fromCharCode(...new Uint8Array(sigBuffer)));

  const signatures = svixSignature.split(" ").filter(Boolean);
  for (const sig of signatures) {
    const commaIdx = sig.indexOf(",");
    if (commaIdx <= 0) continue;
    const version = sig.slice(0, commaIdx);
    const hash = sig.slice(commaIdx + 1);
    if (version === "v1" && constantTimeEquals(hash, computedSig)) {
      return { valid: true };
    }
  }

  return { valid: false, reason: "Invalid signature" };
}

function extractPureEmail(raw: string): string {
  const str = String(raw ?? "").trim();
  const angleMatch = str.match(/<([^>]+)>/);
  const candidate = (angleMatch ? angleMatch[1] : str).trim();
  const emailMatch = candidate.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return emailMatch ? emailMatch[0].toLowerCase() : candidate.toLowerCase();
}

function normalizeSubjectForMatch(subject: string): string {
  let s = String(subject ?? "").trim();
  while (/^(re|fwd|fw)\s*:\s*/i.test(s)) {
    s = s.replace(/^(re|fwd|fw)\s*:\s*/i, "").trim();
  }
  return s.toLowerCase();
}

function htmlToPlainText(html: string): string {
  return String(html ?? "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function getHeaderCaseInsensitive(
  headers: Record<string, unknown> | undefined | null,
  targetName: string
): string {
  if (!headers || typeof headers !== "object") return "";
  const wanted = targetName.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === wanted && v !== undefined && v !== null) {
      return Array.isArray(v) ? v.join(" ").trim() : String(v).trim();
    }
  }
  return "";
}

function extractMessageIdTokens(headerVal: string): string[] {
  if (!headerVal) return [];
  const bracketed = headerVal.match(/<[^>\s]+>/g) ?? [];
  if (bracketed.length > 0) return bracketed;
  return headerVal
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);
}

interface MatchedContext {
  thread_id: string;
  pin_id: string | null;
  parent_message_id: string | null;
}

async function resolveInboundContext(params: {
  pureFrom: string;
  recipients: string[];
  subject: string;
  inReplyTo: string;
  references: string;
}): Promise<MatchedContext | null> {
  const { pureFrom, recipients, subject, inReplyTo, references } = params;

  // 1. Exact RFC Message-ID / References match (or UUID embedded in Resend message-id)
  const refTokens = [
    ...extractMessageIdTokens(inReplyTo),
    ...extractMessageIdTokens(references),
  ];

  if (refTokens.length > 0) {
    const { data: byRfc } = await supabaseAdmin
      .from("moderator_emails")
      .select("thread_id, pin_id, parent_message_id")
      .in("rfc_message_id", refTokens)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (byRfc) return byRfc;

    const candidateUuids = refTokens
      .map((tok) => {
        const inner = tok.replace(/^<|>$/g, "").split("@")[0] ?? "";
        return UUID_REGEX.test(inner) ? inner : null;
      })
      .filter((v): v is string => Boolean(v));

    if (candidateUuids.length > 0) {
      const { data: byResendId } = await supabaseAdmin
        .from("moderator_emails")
        .select("thread_id, pin_id, parent_message_id")
        .in("resend_email_id", candidateUuids)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (byResendId) return byResendId;
    }
  }

  // 2. Plus-addressed thread token in recipient address (e.g. reply+<uuid>@domain.com)
  for (const rcpt of recipients) {
    const plusMatch = extractPureEmail(rcpt).match(/\+([0-9a-f-]{36})@/i);
    if (plusMatch && UUID_REGEX.test(plusMatch[1])) {
      const { data: byThread } = await supabaseAdmin
        .from("moderator_emails")
        .select("thread_id, pin_id, parent_message_id")
        .eq("thread_id", plusMatch[1])
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (byThread) return byThread;
    }
  }

  // 3. Counterparty email + matching normalized subject (never merge unrelated topics)
  if (pureFrom) {
    const normIncomingSubject = normalizeSubjectForMatch(subject);
    if (normIncomingSubject) {
      const { data: candidates } = await supabaseAdmin
        .from("moderator_emails")
        .select("thread_id, pin_id, parent_message_id, subject, created_at")
        .or(`to_email.ilike.${pureFrom},from_email.ilike.%${pureFrom}%`)
        .order("created_at", { ascending: false })
        .limit(30);

      if (candidates && candidates.length > 0) {
        const subjectMatch = candidates.find(
          (row) => normalizeSubjectForMatch(row.subject) === normIncomingSubject
        );
        if (subjectMatch) {
          return {
            thread_id: subjectMatch.thread_id,
            pin_id: subjectMatch.pin_id,
            parent_message_id: subjectMatch.parent_message_id,
          };
        }
      }
    }
  }

  return null;
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  if (!RESEND_WEBHOOK_SECRET) {
    return jsonResponse(500, { error: "RESEND_WEBHOOK_SECRET is not configured" });
  }
  if (!RESEND_API_KEY) {
    return jsonResponse(500, { error: "RESEND_API_KEY is not configured" });
  }

  const svixId = req.headers.get("svix-id") ?? "";
  const svixTimestamp = req.headers.get("svix-timestamp") ?? "";
  const svixSignature = req.headers.get("svix-signature") ?? "";

  if (!svixId || !svixTimestamp || !svixSignature) {
    return jsonResponse(400, { error: "Missing Svix signature headers" });
  }

  const rawBody = await req.text();

  const verification = await verifySvixSignature(
    rawBody,
    svixId,
    svixTimestamp,
    svixSignature,
    RESEND_WEBHOOK_SECRET
  );

  if (!verification.valid) {
    return jsonResponse(401, { error: verification.reason || "Invalid webhook signature" });
  }

  let event: {
    type?: string;
    created_at?: string;
    data?: Record<string, unknown>;
  };
  try {
    event = JSON.parse(rawBody);
  } catch {
    return jsonResponse(400, { error: "Invalid JSON payload" });
  }

  const eventType = String(event?.type ?? "");
  const eventData = (event?.data ?? {}) as Record<string, unknown>;

  // Capture RFC Message-ID on outbound emails once Resend emits email.sent
  if (eventType === "email.sent") {
    const emailId = String(eventData.email_id ?? "").trim();
    const messageId = String(eventData.message_id ?? "").trim();
    if (emailId && messageId) {
      await supabaseAdmin
        .from("moderator_emails")
        .update({ rfc_message_id: messageId })
        .eq("resend_email_id", emailId);
    }
    return jsonResponse(200, { ok: true });
  }

  if (eventType !== "email.received") {
    return jsonResponse(200, { ok: true, ignored: eventType });
  }

  const emailId = String(eventData.email_id ?? "").trim();
  if (!emailId) {
    return jsonResponse(400, { error: "Missing data.email_id in email.received webhook" });
  }

  // Idempotency check
  const { data: existingRow } = await supabaseAdmin
    .from("moderator_emails")
    .select("id")
    .eq("resend_email_id", emailId)
    .maybeSingle();

  if (existingRow) {
    return jsonResponse(200, { ok: true, duplicate: true, id: existingRow.id });
  }

  // Fetch full inbound email body and headers via Resend Receiving API
  const resendRes = await fetch(
    `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${RESEND_API_KEY}`,
      },
    }
  );

  if (!resendRes.ok) {
    const errText = await resendRes.text().catch(() => "");
    console.error("Resend receiving API error:", resendRes.status, errText);
    return jsonResponse(502, {
      error: `Failed to fetch received email content (${resendRes.status})`,
    });
  }

  const received = (await resendRes.json()) as Record<string, unknown>;
  const headersObj = (received.headers ?? {}) as Record<string, unknown>;

  const fromEmail = String(received.from ?? eventData.from ?? "").trim() || "Unknown sender";
  const pureFrom = extractPureEmail(fromEmail);

  const toList = Array.isArray(received.to)
    ? received.to.map(String)
    : Array.isArray(eventData.to)
      ? eventData.to.map(String)
      : [];
  const receivedForList = Array.isArray(eventData.received_for)
    ? eventData.received_for.map(String)
    : [];
  const allRecipients = [...toList, ...receivedForList].filter(Boolean);
  const toEmail = allRecipients[0] || "Moderator";

  const subject =
    String(received.subject ?? eventData.subject ?? "").trim() || "(No subject)";

  const rawText = typeof received.text === "string" ? received.text : "";
  const rawHtml = typeof received.html === "string" ? received.html : "";
  const textBody = (rawText.trim() || (rawHtml ? htmlToPlainText(rawHtml) : "")).slice(
    0,
    50000
  );

  const rfcMessageId =
    getHeaderCaseInsensitive(headersObj, "message-id") ||
    String(received.message_id ?? eventData.message_id ?? "").trim() ||
    null;
  const inReplyTo = getHeaderCaseInsensitive(headersObj, "in-reply-to") || null;
  const referencesHeader = getHeaderCaseInsensitive(headersObj, "references") || null;

  const rawAttachments = Array.isArray(received.attachments)
    ? received.attachments
    : Array.isArray(eventData.attachments)
      ? eventData.attachments
      : [];
  const attachments = rawAttachments
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((att) => ({
      id: att.id ? String(att.id) : null,
      filename: att.filename ? String(att.filename) : "attachment",
      content_type: att.content_type ? String(att.content_type) : null,
      content_disposition: att.content_disposition ? String(att.content_disposition) : null,
    }));

  const matched = await resolveInboundContext({
    pureFrom,
    recipients: allRecipients,
    subject,
    inReplyTo: inReplyTo ?? "",
    references: referencesHeader ?? "",
  });

  const rowId = crypto.randomUUID();
  const threadId = matched?.thread_id ?? rowId;
  let pinId = matched?.pin_id ?? null;
  const parentMessageId = matched?.parent_message_id ?? null;

  // If no existing thread matched, first check if the email references a specific pin edit link
  if (!pinId && textBody) {
    const editLinkMatch = textBody.match(
      /\/edit-pin\?[^\s"'<>]*\bid=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
    );
    if (editLinkMatch?.[1]) {
      const { data: linkedPin } = await supabaseAdmin
        .from("pins")
        .select("id")
        .eq("id", editLinkMatch[1])
        .maybeSingle();
      if (linkedPin?.id) {
        pinId = linkedPin.id;
      }
    }
  }

  // Fallback: link to the most recent pin owned by this email address
  if (!pinId && pureFrom) {
    const { data: ownerSecret } = await supabaseAdmin
      .from("pin_owner_secrets")
      .select("pin_id")
      .ilike("admin_email", pureFrom)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (ownerSecret?.pin_id) {
      pinId = ownerSecret.pin_id;
    }
  }

  const { error: insertError } = await supabaseAdmin.from("moderator_emails").insert({
    id: rowId,
    thread_id: threadId,
    direction: "inbound",
    status: "open",
    from_email: fromEmail,
    to_email: toEmail,
    subject,
    text_body: textBody || "(Empty message body)",
    resend_email_id: emailId,
    rfc_message_id: rfcMessageId,
    in_reply_to: inReplyTo,
    references_header: referencesHeader,
    pin_id: pinId,
    parent_message_id: parentMessageId,
    attachments,
  });

  if (insertError) {
    console.error("Failed to insert inbound email:", insertError);
    return jsonResponse(500, { error: "Failed to store inbound email" });
  }

  return jsonResponse(200, {
    ok: true,
    id: rowId,
    threadId,
    matchedExistingThread: Boolean(matched),
  });
});
