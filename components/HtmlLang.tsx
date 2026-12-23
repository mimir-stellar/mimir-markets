"use client";
import { useEffect } from "react";
import { resolveDocumentLang } from "@/i18n/routing";

/**
 * Synchronizes a root document element's `lang` attribute with the active
 * locale. Exported so client-side locale transitions can be unit tested
 * without a browser DOM.
 */
export function syncDocumentLang(
  rootElement: { lang: string } | null | undefined,
  locale: string | undefined | null,
): string {
  const resolved = resolveDocumentLang(locale);
  if (rootElement && rootElement.lang !== resolved) {
    rootElement.lang = resolved;
  }
  return resolved;
}

export default function HtmlLang({ locale }: { locale: string }) {
  useEffect(() => {
    syncDocumentLang(document.documentElement, locale);
  }, [locale]);
  return null;
}
