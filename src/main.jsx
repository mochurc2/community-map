import { useCallback, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import App from "./App.jsx"; // main map page
import EntryGate from "./components/EntryGate.jsx";
import BackgroundGate from "./components/BackgroundGate.jsx";
import SilentSessionRefresher from "./components/SilentSessionRefresher.jsx";
import ConfigErrorNotice from "./components/ConfigErrorNotice.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";
import EditPinPage from "./pages/EditPinPage.jsx";
import { ThemeProvider } from "./context";
import { supabaseConfigError, setSupabaseAccessToken } from "./supabaseClient";
import {
  checkRememberedDevice,
  forgetRememberedDevice,
} from "./utils/turnstileSession";
import "./index.css";

const SESSION_STORAGE_KEY = "turnstile-session";
const PRE_EXPIRY_REFRESH_MS = 90 * 1000;
const BYPASS_GATE_IN_DEV =
  import.meta.env.DEV && import.meta.env.VITE_ENABLE_GATE_IN_DEV !== "true";

const loadStoredSession = () => {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token || !parsed?.expiresAt) return null;
    if (parsed.expiresAt <= Date.now()) {
      window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch (err) {
    console.error("Unable to read stored Turnstile session", err);
    return null;
  }
};

export function Root() {
  const [turnstileSession, setTurnstileSession] = useState(() => {
    const stored = loadStoredSession();
    if (stored?.token) {
      setSupabaseAccessToken(stored.token);
    }
    return stored;
  });
  const [checkingRememberCookie, setCheckingRememberCookie] = useState(
    () => !BYPASS_GATE_IN_DEV && !loadStoredSession()?.token,
  );
  const [isRememberedDevice, setIsRememberedDevice] = useState(false);
  const [canRememberDevice, setCanRememberDevice] = useState(true);
  const [fallbackToFullGate, setFallbackToFullGate] = useState(false);
  const [gateFallbackMessage, setGateFallbackMessage] = useState("");
  const [refreshingSession, setRefreshingSession] = useState(false);

  const clearSession = useCallback(() => {
    setTurnstileSession(null);
    setRefreshingSession(false);
    try {
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem(SESSION_STORAGE_KEY);
      }
    } catch (err) {
      console.error("Unable to clear Turnstile session", err);
    }
    setSupabaseAccessToken(null);
  }, []);

  useEffect(() => {
    if (BYPASS_GATE_IN_DEV) {
      return undefined;
    }

    let cancelled = false;
    checkRememberedDevice().then(({ remembered, available }) => {
      if (cancelled) return;
      setIsRememberedDevice(remembered);
      setCanRememberDevice(available);
      setCheckingRememberCookie(false);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!turnstileSession?.expiresAt) return undefined;
    const remaining = Math.max(0, turnstileSession.expiresAt - Date.now());
    const expiryTimeout = setTimeout(() => {
      clearSession();
    }, remaining);

    let refreshTimeout = null;
    if (isRememberedDevice && remaining > PRE_EXPIRY_REFRESH_MS) {
      refreshTimeout = setTimeout(() => {
        setRefreshingSession(true);
      }, remaining - PRE_EXPIRY_REFRESH_MS);
    }

    return () => {
      clearTimeout(expiryTimeout);
      if (refreshTimeout) clearTimeout(refreshTimeout);
    };
  }, [turnstileSession, isRememberedDevice, clearSession]);

  const handleGateComplete = useCallback(
    async ({ token, expiresIn, sessionId, remembered }) => {
      if (!token || !expiresIn) {
        return { ok: false, message: "Missing Turnstile session token." };
      }
      const expiresAt = Date.now() + expiresIn * 1000;
      const nextSession = { token, expiresAt, sessionId };
      const client = setSupabaseAccessToken(token);
      if (!client) {
        return {
          ok: false,
          message: "Supabase configuration is missing. Check environment variables.",
        };
      }
      try {
        if (typeof window !== "undefined") {
          window.sessionStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(nextSession));
        }
      } catch (err) {
        console.error("Unable to persist Turnstile session", err);
      }
      setTurnstileSession(nextSession);
      setRefreshingSession(false);
      setFallbackToFullGate(false);
      setGateFallbackMessage("");
      if (typeof remembered === "boolean") {
        setIsRememberedDevice(remembered);
      }
      return { ok: true };
    },
    [],
  );

  const handleBackgroundFallback = useCallback((message = "") => {
    setFallbackToFullGate(true);
    setGateFallbackMessage(message || "");
  }, []);

  const handleForgetDevice = useCallback(async () => {
    await forgetRememberedDevice();
    setIsRememberedDevice(false);
    setFallbackToFullGate(false);
    setGateFallbackMessage("");
    clearSession();
  }, [clearSession]);

  if (supabaseConfigError) {
    return <ConfigErrorNotice message={supabaseConfigError.message} />;
  }

  const hasVerifiedSession = BYPASS_GATE_IN_DEV ? true : Boolean(turnstileSession?.token);

  let gateView = null;
  if (!hasVerifiedSession) {
    if (checkingRememberCookie) {
      gateView = (
        <div className="gate-overlay" role="status" aria-live="polite" aria-label="Loading">
          <div className="gate-backdrop" />
          <div className="gate-card gate-card-compact">
            <div className="gate-card-header">
              <h2>Loading...</h2>
              <p className="muted">Checking session status.</p>
            </div>
          </div>
        </div>
      );
    } else if (isRememberedDevice && !fallbackToFullGate) {
      gateView = (
        <BackgroundGate
          onComplete={handleGateComplete}
          onFallback={handleBackgroundFallback}
          onForgetDevice={handleForgetDevice}
        />
      );
    } else {
      gateView = (
        <EntryGate
          onComplete={handleGateComplete}
          initialError={gateFallbackMessage}
          canRememberDevice={canRememberDevice}
        />
      );
    }
  }

  return (
    <BrowserRouter>
      {hasVerifiedSession ? (
        <>
          <Routes>
            <Route
              path="/"
              element={
                <App
                  hasTurnstileSession={hasVerifiedSession}
                  isRememberedDevice={isRememberedDevice}
                  onForgetDevice={handleForgetDevice}
                />
              }
            />
            <Route
              path="/edit-pin"
              element={<EditPinPage hasTurnstileSession={hasVerifiedSession} />}
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
          {!BYPASS_GATE_IN_DEV && (
            <SilentSessionRefresher
              active={refreshingSession && isRememberedDevice}
              onRefresh={handleGateComplete}
              onAbort={() => setRefreshingSession(false)}
            />
          )}
        </>
      ) : (
        gateView
      )}
    </BrowserRouter>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <ThemeProvider>
      <Root />
    </ThemeProvider>
  </ErrorBoundary>,
);
