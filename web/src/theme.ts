/** Theme choice for this device. "system" follows the device's light or dark mode. */
export const THEMES = [
  { id: "system", name: "System", hint: "Forest or Paper, following your device", swatch: ["#121c17", "#f6f4ee", "#5cc08a"] },
  { id: "forest", name: "Forest", hint: "The original deep green", swatch: ["#121c17", "#1b2a22", "#5cc08a"] },
  { id: "paper", name: "Paper", hint: "Light and calm", swatch: ["#f6f4ee", "#ffffff", "#2f8f5b"] },
  { id: "dark", name: "Dark", hint: "Plain graphite", swatch: ["#0e0f11", "#18191d", "#8ab4f8"] },
  { id: "nuclear", name: "Nuclear", hint: "Radioactive green and hazard stripes", swatch: ["#090c05", "#ffd400", "#b6ff2e"] },
  { id: "storms", name: "Storms", hint: "Rain, thunderheads and lightning", swatch: ["#0d121b", "#2a3650", "#7cc4ff"] },
  { id: "tropical", name: "Tropical", hint: "Sand, lagoon and sunset", swatch: ["#fff8ec", "#ff6f59", "#00a693"] },
  { id: "laser", name: "Laser", hint: "Neon synthwave", swatch: ["#07060d", "#22e7ff", "#ff2bd6"] },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];

const KEY = "racky.theme";
export const getTheme = (): ThemeId => (localStorage.getItem(KEY) as ThemeId) || "system";

export function applyTheme(id: ThemeId = getTheme()) {
  const html = document.documentElement;
  if (id === "system") html.removeAttribute("data-theme");
  else html.setAttribute("data-theme", id);
  // Phone status bar / window colour follows the theme background.
  requestAnimationFrame(() => {
    const bg = getComputedStyle(html).getPropertyValue("--bg").trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg || "#14201a");
  });
}

export function setTheme(id: ThemeId) {
  localStorage.setItem(KEY, id);
  applyTheme(id);
}
