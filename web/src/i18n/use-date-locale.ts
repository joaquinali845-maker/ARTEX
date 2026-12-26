"use client";

import { enUS } from "date-fns/locale/en-US";
import { es } from "date-fns/locale/es";
import { zhCN } from "date-fns/locale/zh-CN";

import { useLiveTranslation } from "./use-live-translation";

const DATE_FORMATS = {
  es: { dateLocale: es, datePattern: "d MMM yyyy" },
  en: { dateLocale: enUS, datePattern: "MMM d, yyyy" },
  "zh-CN": { dateLocale: zhCN, datePattern: "yyyy年M月d日" },
};

export function useDateLocale() {
  const { locale } = useLiveTranslation();
  return { locale, ...DATE_FORMATS[locale] };
}
