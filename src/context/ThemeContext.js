import { createContext, useContext } from "react";

export const THEME_STORAGE_KEY = "community-map-theme";

export const ThemeContext = createContext({
  mode: "light",
  isDark: false,
  setMode: () => {},
  toggleTheme: () => {},
});

export const useTheme = () => useContext(ThemeContext);
