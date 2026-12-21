import { useEffect, useMemo, useRef, useState } from "react";
import PolicyModal from "./PolicyModal";
import { useTheme } from "../context";
import privacyPolicyContent from "../../PrivacyPolicy.md?raw";
import termsContent from "../../ToS.md?raw";
import {
  TURNSTILE_SITE_KEY,
  exchangeTurnstileToken,
  loadTurnstileScript,
  setRememberedDevice,
} from "../utils/turnstileSession";

function EntryGate({ onComplete, initialError = "", canRememberDevice = true }) {
  const { mode: themeMode } = useTheme();
  const [ageConfirmed, setAgeConfirmed] = useState(false);
  const [policyConfirmed, setPolicyConfirmed] = useState(false);
  const [rememberDevice, setRememberDevice] = useState(false);
  const [error, setError] = useState(initialError);
  const [submitting, setSubmitting] = useState(false);
  const [turnstileReady, setTurnstileReady] = useState(
    () => typeof window !== "undefined" && Boolean(window.turnstile),
  );
  const [policyModal, setPolicyModal] = useState(null);
  const widgetContainerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const [token, setToken] = useState("");

  const missingKey = useMemo(() => !TURNSTILE_SITE_KEY, []);

  useEffect(() => {
    if (turnstileReady) return undefined;

    let cancelled = false;
    loadTurnstileScript()
      .then(() => {
        if (!cancelled) setTurnstileReady(true);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err?.message ||
              "We couldn't load the verification widget. Please check your connection or disable blockers.",
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [turnstileReady]);

  useEffect(() => {
    if (!turnstileReady || !widgetContainerRef.current || !TURNSTILE_SITE_KEY) return undefined;
    if (!window.turnstile) return undefined;
    if (widgetIdRef.current) return undefined;

    try {
      widgetIdRef.current = window.turnstile.render(widgetContainerRef.current, {
        sitekey: TURNSTILE_SITE_KEY,
        theme: themeMode === "dark" ? "dark" : "light",
        callback: (newToken) => {
          setToken(newToken);
          setError("");
        },
        "expired-callback": () => setToken(""),
        "error-callback": () => setError("Verification failed. Please retry."),
      });
    } catch (err) {
      console.error("Error rendering Turnstile", err);
    }

    return () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors
        }
      }
      widgetIdRef.current = null;
    };
  }, [themeMode, turnstileReady]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!ageConfirmed) {
      setError("You must confirm you are 18 or older.");
      return;
    }
    if (!policyConfirmed) {
      setError("You must agree to the Terms of Service and Privacy Policy.");
      return;
    }
    if (!token) {
      setError("Please complete the Cloudflare Turnstile check.");
      return;
    }

    setSubmitting(true);
    setError("");

    const exchange = await exchangeTurnstileToken(token);
    if (!exchange.ok) {
      setError(exchange.error || "Verification failed. Please refresh and try again.");
      if (window.turnstile && widgetIdRef.current) {
        window.turnstile.reset(widgetIdRef.current);
      }
      setToken("");
      setSubmitting(false);
      return;
    }

    let remembered = false;
    let rememberExpiresAt = null;
    if (canRememberDevice && rememberDevice) {
      const rememberResult = await setRememberedDevice({
        token: exchange.token,
        ageConfirmed,
        policyConfirmed,
      });
      if (rememberResult.ok) {
        remembered = true;
        rememberExpiresAt = rememberResult.expiresAt;
      }
    }

    const result = await onComplete({
      token: exchange.token,
      expiresIn: exchange.expiresIn,
      sessionId: exchange.sessionId,
      remembered,
      rememberExpiresAt,
    });

    if (result?.ok === false) {
      setError(result?.message || "Unable to start Supabase session. Please retry.");
      if (window.turnstile && widgetIdRef.current) {
        window.turnstile.reset(widgetIdRef.current);
      }
      setToken("");
      setSubmitting(false);
      return;
    }

    setSubmitting(false);
  };

  const closePolicy = () => setPolicyModal(null);
  const policyTitle = policyModal === "tos" ? "Terms of Service" : "Privacy Policy";
  const policyContent = policyModal === "tos" ? termsContent : privacyPolicyContent;

  return (
    <div className="gate-overlay" role="dialog" aria-modal="true" aria-label="Safety gate">
      <div className="gate-backdrop" />
      <div className="gate-card">
        <div className="gate-card-header">
          <p className="pill muted-pill">Restricted to adults 18+</p>
          <h2>Quick safety check</h2>
          <p className="muted">
            Please confirm you are an adult, agree to the site policies, and complete the verification
            to continue to the map.
          </p>
        </div>

        <form className="gate-form" onSubmit={handleSubmit}>
          <label className="checkbox-label gate-checkbox">
            <input
              type="checkbox"
              checked={ageConfirmed}
              onChange={(e) => setAgeConfirmed(e.target.checked)}
            />
            <span>I confirm that I am 18 years of age or older.</span>
          </label>

          <label className="checkbox-label gate-checkbox">
            <input
              type="checkbox"
              checked={policyConfirmed}
              onChange={(e) => setPolicyConfirmed(e.target.checked)}
            />
            <span>
              I agree to the{" "}
              <button type="button" className="inline-link" onClick={() => setPolicyModal("tos")}>
                Terms of Service
              </button>{" "}
              and{" "}
              <button type="button" className="inline-link" onClick={() => setPolicyModal("privacy")}>
                Privacy Policy
              </button>
              .
            </span>
          </label>

          {canRememberDevice && (
            <label className="checkbox-label gate-checkbox gate-checkbox-optional">
              <input
                type="checkbox"
                checked={rememberDevice}
                onChange={(e) => setRememberDevice(e.target.checked)}
              />
              <span>
                Remember this private device for 30 days{" "}
                <span className="muted">
                  (optional &mdash; skips this screen using a secure cookie; leave unchecked on shared
                  devices).
                </span>
              </span>
            </label>
          )}

          <div className="gate-turnstile">
            {missingKey ? (
              <p className="status error">
                Missing Cloudflare Turnstile site key. Set VITE_TURNSTILE_SITE_KEY in your .env file.
              </p>
            ) : (
              <div className="turnstile-container" ref={widgetContainerRef}>
                {!turnstileReady && <p className="muted">Loading verification...</p>}
              </div>
            )}
          </div>

          {error && <p className="status error">{error}</p>}

          <button type="submit" className="primary" disabled={submitting || missingKey}>
            {submitting ? "Checking..." : "Enter the site"}
          </button>
          <p className="gate-footnote">
            You need to complete this check before you can view or edit the map.
          </p>
        </form>
      </div>

      {policyModal && (
        <PolicyModal title={policyTitle} content={policyContent} onClose={closePolicy} />
      )}
    </div>
  );
}

export default EntryGate;
