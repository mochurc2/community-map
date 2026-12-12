import { useEffect, useMemo, useState } from "react";
import { ThemeContext, THEME_STORAGE_KEY } from "./ThemeContext.js";

const getInitialMode = () => {
  if (typeof window === "undefined") return "light";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark") return stored;
    if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) {
      return "dark";
    }
    return "light";
  } catch (error) {
    console.error("theme read failed", error);
    return "light";
  }
};

export function ThemeProvider({ children }) {
  const [mode, setMode] = useState(() => {
    const initial = getInitialMode();
    if (typeof document !== "undefined") {
      document.documentElement.setAttribute("data-theme", initial);
      document.documentElement.style.colorScheme = initial === "dark" ? "dark" : "light";
    }
    return initial;
  });

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.setAttribute("data-theme", mode);
    document.documentElement.style.colorScheme = mode === "dark" ? "dark" : "light";
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch (error) {
      console.error("theme persist failed", error);
    }
  }, [mode]);

  const value = useMemo(
    () => ({
      mode,
      isDark: mode === "dark",
      setMode,
      toggleTheme: () => setMode((current) => (current === "dark" ? "light" : "dark")),
    }),
    [mode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export default ThemeProvider;
