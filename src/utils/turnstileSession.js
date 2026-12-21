export const TURNSTILE_SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY || "";

const supabaseBaseUrl = import.meta.env.VITE_SUPABASE_URL?.replace(/\/$/, "") || "";
export const SUPABASE_FUNCTION_URL = supabaseBaseUrl
  ? `${supabaseBaseUrl}/functions/v1/verify-turnstile`
  : "";
export const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || "";

const FINGERPRINT_STORAGE_KEY = "turnstile-fingerprint-id";
const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const CSRF_HEADER_VALUE = "community-map";

let turnstileLoadPromise = null;

export function getOrCreateFingerprint() {
  if (typeof window === "undefined") return "";
  try {
    const stored = window.localStorage.getItem(FINGERPRINT_STORAGE_KEY);
    if (stored) return stored;
    const generated =
      typeof crypto !== "undefined" && crypto.randomUUID
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    window.localStorage.setItem(FINGERPRINT_STORAGE_KEY, generated);
    return generated;
  } catch {
    return "";
  }
}

export function loadTurnstileScript() {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("Window is unavailable."));
  }
  if (window.turnstile) {
    return Promise.resolve(window.turnstile);
  }
  if (turnstileLoadPromise) {
    return turnstileLoadPromise;
  }

  turnstileLoadPromise = new Promise((resolve, reject) => {
    const onLoad = () => {
      if (window.turnstile) {
        resolve(window.turnstile);
      } else {
        turnstileLoadPromise = null;
        reject(new Error("Turnstile script loaded without initializing."));
      }
    };
    const onError = () => {
      turnstileLoadPromise = null;
      reject(
        new Error(
          "We couldn't load the verification widget. Please check your connection or disable blockers.",
        ),
      );
    };

    const existingScript = document.querySelector(`script[src="${TURNSTILE_SCRIPT_SRC}"]`);
    if (existingScript) {
      existingScript.addEventListener("load", onLoad, { once: true });
      existingScript.addEventListener("error", onError, { once: true });
      return;
    }

    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.addEventListener("load", onLoad, { once: true });
    script.addEventListener("error", onError, { once: true });
    document.head.appendChild(script);
  });

  return turnstileLoadPromise;
}

export async function exchangeTurnstileToken(token) {
  if (!token) {
    return { ok: false, error: "Please complete the Cloudflare Turnstile check." };
  }
  if (!SUPABASE_FUNCTION_URL || !SUPABASE_ANON_KEY) {
    return {
      ok: false,
      error: "Missing Supabase config. Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.",
    };
  }

  try {
    const fingerprint = getOrCreateFingerprint();
    const response = await fetch(SUPABASE_FUNCTION_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      },
      body: JSON.stringify({
        token,
        fingerprint,
      }),
      cache: "no-store",
    });

    const payload = await response.json().catch(() => ({}));

    if (!response.ok) {
      const message =
        payload?.error ||
        payload?.message ||
        (response.status === 429
          ? "Too many attempts. Please wait a minute before trying again."
          : "Verification failed. Please refresh and try again.");
      return { ok: false, error: message, status: response.status };
    }

    if (!payload?.token || !payload?.expires_in) {
      return { ok: false, error: "Missing Turnstile session token." };
    }

    return {
      ok: true,
      token: payload.token,
      expiresIn: payload.expires_in,
      sessionId: payload.session_id,
    };
  } catch (err) {
    console.error("Turnstile token exchange failed", err);
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

export async function checkRememberedDevice() {
  try {
    const response = await fetch("/api/session", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
      },
    });
    if (!response.ok) {
      return { remembered: false, available: false, expiresAt: null };
    }
    const contentType = response.headers.get("content-type") || "";
    if (!contentType.toLowerCase().includes("application/json")) {
      return { remembered: false, available: false, expiresAt: null };
    }
    const payload = await response.json();
    return {
      remembered: Boolean(payload?.remembered),
      available: payload?.configured !== false,
      expiresAt: typeof payload?.expiresAt === "number" ? payload.expiresAt : null,
    };
  } catch {
    return { remembered: false, available: false, expiresAt: null };
  }
}

export async function setRememberedDevice({ token, ageConfirmed, policyConfirmed }) {
  try {
    const response = await fetch("/api/session", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": CSRF_HEADER_VALUE,
      },
      body: JSON.stringify({
        token,
        ageConfirmed: Boolean(ageConfirmed),
        policyConfirmed: Boolean(policyConfirmed),
      }),
    });
    const contentType = response.headers.get("content-type") || "";
    const payload = contentType.toLowerCase().includes("application/json")
      ? await response.json().catch(() => ({}))
      : {};
    if (!response.ok || !payload?.remembered) {
      return { ok: false, error: payload?.error || null };
    }
    return {
      ok: true,
      expiresAt: typeof payload?.expiresAt === "number" ? payload.expiresAt : null,
    };
  } catch {
    return { ok: false, error: null };
  }
}

export async function forgetRememberedDevice() {
  try {
    await fetch("/api/session/logout", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        "X-Requested-With": CSRF_HEADER_VALUE,
      },
    });
  } catch (err) {
    console.error("Unable to clear remembered device cookie", err);
  }
}
