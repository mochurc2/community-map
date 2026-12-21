import { useEffect, useRef, useState } from "react";
import { useTheme } from "../context";
import {
  TURNSTILE_SITE_KEY,
  exchangeTurnstileToken,
  loadTurnstileScript,
} from "../utils/turnstileSession";

const SILENT_TIMEOUT_MS = 12000;

function BackgroundGate({ onComplete, onFallback, onForgetDevice }) {
  const { mode: themeMode } = useTheme();
  const [needsInteraction, setNeedsInteraction] = useState(false);
  const [statusMessage, setStatusMessage] = useState("Verifying your session...");
  const [error, setError] = useState("");
  const [forgetting, setForgetting] = useState(false);

  const widgetContainerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const interactiveRef = useRef(false);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  const onFallbackRef = useRef(onFallback);

  useEffect(() => {
    onCompleteRef.current = onComplete;
  }, [onComplete]);

  useEffect(() => {
    onFallbackRef.current = onFallback;
  }, [onFallback]);

  useEffect(() => {
    if (!TURNSTILE_SITE_KEY) {
      onFallbackRef.current?.();
      return undefined;
    }

    let cancelled = false;
    let timeoutId = null;

    const triggerFallback = (reason) => {
      if (cancelled || completedRef.current) return;
      completedRef.current = true;
      if (timeoutId) clearTimeout(timeoutId);
      onFallbackRef.current?.(reason);
    };

    timeoutId = setTimeout(() => {
      if (!interactiveRef.current && !completedRef.current) {
        triggerFallback("Automatic verification timed out. Please confirm below to continue.");
      }
    }, SILENT_TIMEOUT_MS);

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || completedRef.current || !widgetContainerRef.current) return;
        if (widgetIdRef.current) return;

        widgetIdRef.current = turnstile.render(widgetContainerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          theme: themeMode === "dark" ? "dark" : "light",
          appearance: "interaction-only",
          "before-interactive-callback": () => {
            if (cancelled) return;
            interactiveRef.current = true;
            if (timeoutId) clearTimeout(timeoutId);
            setNeedsInteraction(true);
            setStatusMessage("Complete the quick human check to continue.");
          },
          "after-interactive-callback": () => {
            if (cancelled) return;
            setStatusMessage("Finishing verification...");
          },
          callback: async (token) => {
            if (cancelled || completedRef.current) return;
            if (timeoutId) clearTimeout(timeoutId);
            setError("");
            setStatusMessage("Starting your session...");

            const exchange = await exchangeTurnstileToken(token);
            if (cancelled) return;
            if (!exchange.ok) {
              setError(exchange.error || "Verification failed.");
              if (exchange.status === 429) {
                triggerFallback(exchange.error);
                return;
              }
              if (window.turnstile && widgetIdRef.current) {
                window.turnstile.reset(widgetIdRef.current);
              }
              setNeedsInteraction(true);
              return;
            }

            const result = await onCompleteRef.current?.({
              token: exchange.token,
              expiresIn: exchange.expiresIn,
              sessionId: exchange.sessionId,
              remembered: true,
            });
            if (cancelled) return;
            if (result?.ok === false) {
              triggerFallback(result.message || "Unable to start session. Please retry.");
              return;
            }
            completedRef.current = true;
          },
          "expired-callback": () => {
            if (cancelled || completedRef.current) return;
            if (window.turnstile && widgetIdRef.current) {
              window.turnstile.reset(widgetIdRef.current);
            }
          },
          "error-callback": () => {
            triggerFallback("Automatic verification couldn't complete. Please verify below.");
          },
          "timeout-callback": () => {
            triggerFallback("Verification timed out. Please verify below.");
          },
        });
      })
      .catch((err) => {
        triggerFallback(err?.message || "Unable to load verification widget.");
      });

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore cleanup errors if script unloaded
        }
      }
      widgetIdRef.current = null;
    };
  }, [themeMode]);

  const handleForgetClick = async () => {
    setForgetting(true);
    await onForgetDevice?.();
    setForgetting(false);
  };

  return (
    <div className="gate-overlay" role="dialog" aria-modal="true" aria-label="Session verification">
      <div className="gate-backdrop" />
      <div className="gate-card gate-card-compact">
        <div className="gate-card-header">
          <p className="pill muted-pill">Remembered device</p>
          <h2>{needsInteraction ? "Quick human check" : "Welcome back"}</h2>
          <p className="muted">{statusMessage}</p>
        </div>

        <div className={`gate-turnstile ${needsInteraction ? "" : "gate-turnstile-silent"}`}>
          <div className="turnstile-container" ref={widgetContainerRef} />
        </div>

        {error && <p className="status error">{error}</p>}

        <div className="gate-secondary-actions">
          <button
            type="button"
            className="inline-link"
            onClick={() => onFallback?.("")}
            disabled={forgetting}
          >
            Show full safety check
          </button>
          <span className="muted" aria-hidden="true">
            &middot;
          </span>
          <button
            type="button"
            className="inline-link"
            onClick={handleForgetClick}
            disabled={forgetting}
          >
            {forgetting ? "Clearing..." : "Forget this device"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default BackgroundGate;
