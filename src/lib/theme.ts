export type ThemeMode = "carbon" | "dark" | "light";

const THEME_KEY = "hg_theme_mode";

export function getThemeMode(): ThemeMode {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === "carbon" || saved === "light" || saved === "dark") return saved;
  } catch {}
  return "carbon";
}

export function applyThemeMode(mode: ThemeMode): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.setAttribute("data-theme", mode);
  root.style.colorScheme = mode === "light" ? "light" : "dark";
}

export function setThemeMode(mode: ThemeMode): void {
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {}
  applyThemeMode(mode);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("hg_theme_changed", { detail: mode }));
  }
}

applyThemeMode(getThemeMode());
