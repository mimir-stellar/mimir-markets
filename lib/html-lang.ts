import { routing } from "@/i18n/routing";

/**
 * Resolves the value that belongs in the document's `lang` attribute.
 *
 * Assistive technology and search engines read `<html lang>` from the
 * server-rendered markup; a locale that only lands after a client effect is
 * read as the browser default until hydration. Both the root layout (server)
 * and `HtmlLang` (client-side locale switches) go through this helper so the
 * two can never disagree about which locale is legitimate.
 *
 * An unsupported or missing segment falls back to the configured default
 * locale instead of widening the document language to something the app never
 * renders.
 */
export function resolveHtmlLang(locale?: string | null): string {
  const supported = routing.locales as readonly string[];
  if (locale && supported.includes(locale)) {
    return locale;
  }
  return routing.defaultLocale;
}
