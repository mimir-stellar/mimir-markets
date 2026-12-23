import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["en", "es"],
  defaultLocale: "en",
  localePrefix: "always",
});

/**
 * Resolves a candidate locale string to a supported document `lang` value.
 * Trims and lowercases input, falling back to `routing.defaultLocale` when
 * missing or unsupported.
 */
export function resolveDocumentLang(
  locale: string | undefined | null,
): (typeof routing.locales)[number] {
  const normalized = locale?.trim().toLowerCase();
  const supported = routing.locales.find((candidate) => candidate === normalized);
  return supported ?? routing.defaultLocale;
}

/**
 * Resolves the active request locale on the server without throwing when
 * rendered outside a locale route segment (e.g. root error fallbacks).
 */
export async function resolveServerDocumentLang(
  readLocale: () => Promise<string | undefined | null>,
): Promise<(typeof routing.locales)[number]> {
  try {
    return resolveDocumentLang(await readLocale());
  } catch {
    return routing.defaultLocale;
  }
}

/**
 * Maps an unknown/supported locale to a locale safe for countdown formatting.
 * Any locale not in the routing config falls back to the default locale.
 */
export function resolveCountdownLocale(
  locale: string | undefined | null,
): (typeof routing.locales)[number] {
  const supported = routing.locales.find((candidate) => candidate === locale);
  if (supported) {
    return supported;
  }
  return routing.defaultLocale;
}
