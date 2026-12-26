import { en, type TranslationKey } from "./locales/en";
import { getActiveLocaleBundle } from "./loader";

export { initLocale } from "./loader";

export function t(key: TranslationKey, ...inserts: string[]): string {
  const text = getActiveLocaleBundle()[key] ?? en[key] ?? key;
  if (!inserts.length) return text;
  return text.replace(/%(\d+)/g, (match: string, index: string) => inserts[Number(index) - 1] ?? match);
}

export { type TranslationKey } from "./locales/en";
