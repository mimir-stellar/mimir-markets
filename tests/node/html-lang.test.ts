/**
 * Server-rendered <html lang> and client-side HtmlLang sync tests (#1173).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { resolveDocumentLang, resolveServerDocumentLang, routing } from "../../i18n/routing";
import { syncDocumentLang } from "../../components/HtmlLang";

test("resolveDocumentLang normalizes supported locales and falls back to defaultLocale", () => {
  assert.equal(resolveDocumentLang("en"), "en");
  assert.equal(resolveDocumentLang("es"), "es");
  assert.equal(resolveDocumentLang(" ES "), "es");
  assert.equal(resolveDocumentLang("fr"), routing.defaultLocale);
  assert.equal(resolveDocumentLang(""), routing.defaultLocale);
  assert.equal(resolveDocumentLang(null), routing.defaultLocale);
  assert.equal(resolveDocumentLang(undefined), routing.defaultLocale);
});

test("resolveServerDocumentLang resolves server locale and falls back cleanly on errors", async () => {
  assert.equal(await resolveServerDocumentLang(async () => "es"), "es");
  assert.equal(await resolveServerDocumentLang(async () => "en"), "en");
  assert.equal(await resolveServerDocumentLang(async () => "pt"), routing.defaultLocale);
  assert.equal(
    await resolveServerDocumentLang(async () => {
      throw new Error("no request locale context");
    }),
    routing.defaultLocale,
  );
});

test("syncDocumentLang updates documentElement.lang on client-side locale transitions", () => {
  const root = { lang: "en" };
  assert.equal(syncDocumentLang(root, "es"), "es");
  assert.equal(root.lang, "es");

  // Unsupported locale falls back cleanly to defaultLocale
  assert.equal(syncDocumentLang(root, "de"), "en");
  assert.equal(root.lang, "en");

  // Tolerates missing root element
  assert.equal(syncDocumentLang(null, "es"), "es");
});

test("RootLayout renders lang on the server <html> element and LocaleLayout keeps HtmlLang mounted", () => {
  const rootLayoutSrc = readFileSync(join(process.cwd(), "app/layout.tsx"), "utf8");
  assert.match(rootLayoutSrc, /getLocale\s*\}\s*from\s*"next-intl\/server"/);
  assert.match(rootLayoutSrc, /<html[\s\S]*?lang=\{lang\}/);

  const localeLayoutSrc = readFileSync(join(process.cwd(), "app/[locale]/layout.tsx"), "utf8");
  assert.match(localeLayoutSrc, /<HtmlLang\s+locale=\{locale\}\s*\/>/);
});
