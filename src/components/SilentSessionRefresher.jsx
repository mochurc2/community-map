import { useEffect, useRef } from "react";
import {
  TURNSTILE_SITE_KEY,
  exchangeTurnstileToken,
  loadTurnstileScript,
} from "../utils/turnstileSession";

const SILENT_REFRESH_TIMEOUT_MS = 15000;

/**
 * Quietly obtains a fresh Turnstile JWT in the background before the current one expires.
 * Only mounts when the user opted into "Remember this private device" and stays invisible:
 * if Cloudflare requests user interaction or errors, it aborts silently and lets the normal
 * expiry flow handle re-verification cleanly.
 */
function SilentSessionRefresher({ active, onRefresh, onAbort }) {
  const containerRef = useRef(null);
  const widgetIdRef = useRef(null);
  const onRefreshRef = useRef(onRefresh);
  const onAbortRef = useRef(onAbort);

  useEffect(() => {
    onRefreshRef.current = onRefresh;
  }, [onRefresh]);

  useEffect(() => {
    onAbortRef.current = onAbort;
  }, [onAbort]);

  useEffect(() => {
    if (!active || !TURNSTILE_SITE_KEY) return undefined;

    let cancelled = false;
    let finished = false;

    const cleanupWidget = () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // Ignore teardown errors
        }
      }
      widgetIdRef.current = null;
    };

    const abort = () => {
      if (cancelled || finished) return;
      finished = true;
      cleanupWidget();
      onAbortRef.current?.();
    };

    const timeoutId = setTimeout(abort, SILENT_REFRESH_TIMEOUT_MS);

    loadTurnstileScript()
      .then((turnstile) => {
        if (cancelled || finished || !containerRef.current) return;

        widgetIdRef.current = turnstile.render(containerRef.current, {
          sitekey: TURNSTILE_SITE_KEY,
          appearance: "interaction-only",
          "before-interactive-callback": () => {
            // Do not interrupt active browsing with a hidden challenge; let normal expiry prompt cleanly.
            abort();
          },
          callback: async (token) => {
            if (cancelled || finished) return;
            const exchange = await exchangeTurnstileToken(token);
            if (cancelled || finished) return;
            finished = true;
            clearTimeout(timeoutId);
            cleanupWidget();
            if (exchange.ok) {
              await onRefreshRef.current?.({
                token: exchange.token,
                expiresIn: exchange.expiresIn,
                sessionId: exchange.sessionId,
                remembered: true,
              });
            } else {
              onAbortRef.current?.();
            }
          },
          "error-callback": abort,
          "timeout-callback": abort,
          "expired-callback": abort,
        });
      })
      .catch(abort);

    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      cleanupWidget();
    };
  }, [active]);

  if (!active) return null;

  return <div ref={containerRef} className="sr-only-turnstile" aria-hidden="true" />;
}

export default SilentSessionRefresher;
