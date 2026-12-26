import type { i18n } from "i18next";

import { SUPPORTED_LOCALES } from "./config";

export function matchesSettingsQuery(instance: Pick<i18n, "t">, keywordKey: string, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const keywords = SUPPORTED_LOCALES.map((lng) => instance.t(keywordKey, { lng })).join(" ");
  return keywords.toLowerCase().includes(normalized);
}
