"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";

type Theme = "night" | "day";
const ThemeContext = createContext<{ theme: Theme; toggleTheme: () => void }>({
  theme: "night",
  toggleTheme: () => {},
});

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("night");

  useEffect(() => {
    const saved = window.localStorage.getItem("tumpt-storefront-theme");
    if (saved === "day" || saved === "night") setTheme(saved);
  }, []);

  function toggleTheme() {
    setTheme((current) => {
      const next = current === "night" ? "day" : "night";
      window.localStorage.setItem("tumpt-storefront-theme", next);
      return next;
    });
  }

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      <div className="storefront-theme min-h-dvh" data-theme={theme}>
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

export function useStorefrontTheme() {
  return useContext(ThemeContext);
}

export function StorefrontThemeToggle() {
  const { theme, toggleTheme } = useStorefrontTheme();
  const next = theme === "night" ? "Day" : "Night";
  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={`Switch to ${next} theme`}
      title={`Switch to ${next} theme`}
      className="press grid size-10 shrink-0 place-items-center rounded-full glass text-cream-200 transition-colors"
    >
      {theme === "night" ? <Sun className="size-[18px]" /> : <Moon className="size-[18px]" />}
    </button>
  );
}
