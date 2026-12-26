export const DEFAULT_LOCALE = "es";
export const SUPPORTED_LOCALES = [DEFAULT_LOCALE, "zh-CN", "en"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export const LOCALE_STORAGE_KEY = "artex_locale";

export function resolveLocale(value: string | null | undefined): AppLocale {
  if (/^en(?:-|$)/i.test(value ?? "")) return "en";
  if (/^zh(?:-|$)/i.test(value ?? "")) return "zh-CN";
  return DEFAULT_LOCALE;
}

// For component-local copy that is not part of the message catalogs.
export function pickText(locale: AppLocale, zh: string, en: string, es: string): string {
  if (locale === "es") return es;
  return locale === "en" ? en : zh;
}
