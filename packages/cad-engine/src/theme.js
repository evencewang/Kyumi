export const THEME_KEY = 'kyumi-cad-lab-theme';
// Card UX1 (13A): the stored choice is Light, Dark or System; nothing stored means Light.
export const THEME_CHOICES = Object.freeze(['light', 'dark', 'system']);
export const normalizeTheme = value => THEME_CHOICES.includes(value) ? value : 'light';
// The theme drawn: Dark for Dark, and for System while the system asks for dark; else Light.
export const resolveTheme = (value, prefersDark = false) => {
  const choice = normalizeTheme(value);
  return choice === 'dark' || (choice === 'system' && Boolean(prefersDark)) ? 'dark' : 'light';
};
// The early script in index.html (before the first frame, so there is no flash) applies this same rule; kept here so the
// rule has a test. `stored` is the raw stored value.
export const earlyDark = (stored, prefersDark = false) => resolveTheme(stored, prefersDark) === 'dark';
export function readTheme(storage) {
  try { return normalizeTheme(storage.getItem(THEME_KEY)); } catch { return 'light'; }
}
export function saveTheme(storage, theme) {
  try { storage.setItem(THEME_KEY, normalizeTheme(theme)); } catch { /* In-memory theme remains usable. */ }
}

// The model ground (card S1; turn 2 alignment item 8: "Model ground in Dark stays dark, as the live app (#131313)").
// Light keeps --bg-canvas; Dark is the live app's #131313 (the Dark --bg-surface), no longer black.
export const MODEL_GROUND = Object.freeze({light: 0xf7fafa, dark: 0x131313});

// `theme` is the resolved theme ('light' or 'dark'); a System choice is resolved by the caller first.
export function syncViewerTheme(viewer, theme) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  viewer.setTheme(normalized);
  // Keep the scene background empty: the native GPU picker renders this same
  // scene into its ID target and expects background ID 0. The viewer manually
  // clears every CAD frame, so an opaque clear colour gives the viewport a
  // reliable theme ground without contaminating picking.
  if (viewer.ready && viewer.rendered?.scene) viewer.rendered.scene.background = null;
  if (viewer.renderer) {
    viewer.renderer.setRenderTarget?.(null);
    viewer.renderer.setClearColor(normalized === 'dark' ? MODEL_GROUND.dark : MODEL_GROUND.light, 1);
    viewer.renderer.clear?.(true, true, true);
  }
  viewer.update?.(true, false);
  return normalized;
}
