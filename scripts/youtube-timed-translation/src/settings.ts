export interface Settings {
  enabled: boolean;
  target: string;
  showOriginal: boolean;
  /** A font family name, or "" for the default font list. */
  fontFamily: string;
  /** A factor for the text size, from MIN_SCALE to MAX_SCALE. */
  fontScale: number;
}

export const DEFAULTS: Settings = { enabled: true, target: "zh-TW", showOriginal: true, fontFamily: "", fontScale: 1 };

export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2;

export interface Store {
  get<T>(key: string, fallback: T): T;
  set(key: string, value: unknown): void;
}

export function loadSettings(store: Store): Settings {
  const target = store.get<unknown>("target", DEFAULTS.target);
  const fontFamily = store.get<unknown>("fontFamily", DEFAULTS.fontFamily);
  return {
    enabled: store.get<unknown>("enabled", DEFAULTS.enabled) !== false,
    target: (typeof target === "string" && normalizeTarget(target)) || DEFAULTS.target,
    showOriginal: store.get<unknown>("showOriginal", DEFAULTS.showOriginal) !== false,
    fontFamily: typeof fontFamily === "string" ? normalizeFont(fontFamily) : DEFAULTS.fontFamily,
    fontScale: normalizeScale(store.get<unknown>("fontScale", DEFAULTS.fontScale)),
  };
}

export function saveSettings(store: Store, settings: Settings): void {
  store.set("enabled", settings.enabled);
  store.set("target", settings.target);
  store.set("showOriginal", settings.showOriginal);
  store.set("fontFamily", settings.fontFamily);
  store.set("fontScale", settings.fontScale);
}

/**
 * A tag that Intl.getCanonicalLocales accepts (a Unicode BCP 47 locale identifier) and whose
 * language is a two- or three-letter code, such as "zh-TW", "ja", "es-419", or "zh-Hant-TW", kept
 * as typed. That is a subset of BCP 47: an extended language subtag ("zh-yue") or a grandfathered
 * tag ("i-klingon") is refused. The canonical form can change the code ("tl"
 * becomes "fil", "iw" becomes "he"), and Google Translate may not treat those the same. A
 * well-formed tag is not always a language that Google Translate takes.
 */
export function normalizeTarget(input: string): string | null {
  const tag = input.trim();
  if (!/^[A-Za-z]{2,3}(-|$)/.test(tag)) return null;
  try {
    Intl.getCanonicalLocales(tag);
  } catch {
    return null;
  }
  return tag;
}

/** A font family name without quotes, backslashes, or the characters that end a CSS value. */
export function normalizeFont(input: string): string {
  return input.replace(/["'\\;{}<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 100);
}

/** A text size factor in steps of 0.1 between MIN_SCALE and MAX_SCALE. */
export function normalizeScale(input: unknown): number {
  const n = typeof input === "number" ? input : Number(input);
  if (input === null || input === "" || !Number.isFinite(n)) return DEFAULTS.fontScale;
  return Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, n)) * 10) / 10;
}

export interface Menu {
  register(label: string, onClick: () => void): unknown;
}

/** The userscript manager menu has one item, which opens the configuration panel in the player. */
export function installMenu(menu: Menu, open: () => void): void {
  menu.register("Timed translation configuration", open);
}
