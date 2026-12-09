export type AccentId = "default" | "crimson" | "ocean" | "purple" | "forest" | "sunset" | "graphite";
export type ThemeMode = "light" | "dark" | "system";

export const accentOptions: { id: AccentId; label: string; color: string }[] = [
  { id: "default", label: "Busy Beaver default", color: "#750014" },
  { id: "crimson", label: "Cranberry red", color: "#a31f34" },
  { id: "ocean", label: "Ocean blue", color: "#087da6" },
  { id: "purple", label: "Purple", color: "#7046a5" },
  { id: "forest", label: "Forest green", color: "#39734c" },
  { id: "sunset", label: "Sunset orange", color: "#bd5b31" },
  { id: "graphite", label: "Graphite", color: "#48545e" },
];

export function applyAccent(root: HTMLElement, accent: AccentId) {
  root.dataset.accent = accent;
  root.dataset.colorTheme = accent === "purple" ? "lavender" : accent;
}

export function applyStoredAppearance() {
  const root = document.documentElement;
  let mode: ThemeMode = "light";
  let accent: AccentId = "default";
  try {
    const savedMode = localStorage.getItem("sidequest-theme-mode") ?? localStorage.getItem("sidequest-theme");
    if (savedMode === "light" || savedMode === "dark" || savedMode === "system") mode = savedMode;
    const savedAccent = localStorage.getItem("sidequest-accent");
    if (accentOptions.some(option => option.id === savedAccent)) accent = savedAccent as AccentId;
  } catch { /* The default appearance still applies when storage is unavailable. */ }
  root.dataset.theme = mode === "system" ? window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light" : mode;
  applyAccent(root, accent);
}
