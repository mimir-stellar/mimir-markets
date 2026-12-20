"use client";
import { useEffect } from "react";

import { resolveHtmlLang } from "@/lib/html-lang";

export default function HtmlLang({ locale }: { locale: string }) {
  useEffect(() => {
    // The root layout already emitted this locale server-side; repeating it
    // keeps the document in sync when the locale changes without a full
    // reload, and repairs it if an unsupported segment slipped through.
    document.documentElement.lang = resolveHtmlLang(locale);
  }, [locale]);
  return null;
}
