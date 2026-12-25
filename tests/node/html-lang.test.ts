/**
 * @module tests/node/html-lang.test.ts
 *
 * Coverage for the server-rendered document language (issue #1173):
 * `lib/html-lang.ts` resolution rules, plus source-level guards that the root
 * layout emits `lang` on the server and that the client-side sync still runs.
 *
 * Run: node --import tsx --test tests/node/html-lang.test.ts
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { resolveHtmlLang } from "@/lib/html-lang";
import { routing } from "@/i18n/routing";

const root = join(__dirname, "..", "..");
const read = (file: string) => readFileSync(join(root, file), "utf-8");

/** Extracts the opening `<html …>` element from a layout source file. */
function htmlOpenTag(source: string): string {
  // Comments in this file quote `<html lang>` while explaining the fix; only
  // real JSX counts.
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const match = code.match(/<html\b[^>]*>/);
  assert.ok(match, "layout should render an <html> element");
  return match[0];
}

describe("resolveHtmlLang", () => {
  it("keeps a supported locale as the document language", () => {
    for (const locale of routing.locales) {
      assert.equal(resolveHtmlLang(locale), locale);
    }
  });

  it("returns the default locale for a missing segment", () => {
    assert.equal(resolveHtmlLang(undefined), routing.defaultLocale);
    assert.equal(resolveHtmlLang(null), routing.defaultLocale);
    assert.equal(resolveHtmlLang(""), routing.defaultLocale);
  });

  it("never widens the document language to an unsupported segment", () => {
    assert.equal(resolveHtmlLang("fr"), routing.defaultLocale);
    assert.equal(resolveHtmlLang("en-GB-x-private"), routing.defaultLocale);
    assert.equal(resolveHtmlLang("../en"), routing.defaultLocale);
  });

  it("is case-sensitive like the router: an uppercased locale falls back", () => {
    assert.equal(resolveHtmlLang("EN"), routing.defaultLocale);
  });

  it("always resolves to a locale the router itself would accept", () => {
    assert.ok(
      (routing.locales as readonly string[]).includes(resolveHtmlLang("xx")),
      "fallback must be a shipped locale"
    );
  });
});

describe("root layout emits the document language server-side", () => {
  const layout = read("app/layout.tsx");

  it("sets lang on the <html> element rather than leaving it to a client effect", () => {
    const tag = htmlOpenTag(layout);
    assert.match(tag, /\blang=\{lang\}/, "<html> should receive a lang prop");
    assert.match(tag, /\bclassName=/, "existing attributes should be preserved");
  });

  it("derives that value from the routing config", () => {
    assert.match(
      layout,
      /import\s+\{[^}]*resolveHtmlLang[^}]*\}\s+from\s+"@\/lib\/html-lang"/,
      "root layout should use the shared resolver"
    );
    assert.match(
      layout,
      /routing\.locales\.length === 1[\s\S]{0,160}resolveHtmlLang\(routing\.locales\[0\]\)/,
      "a single-locale build should resolve statically from the routing config"
    );
    assert.match(
      layout,
      /await getLocale\(\)/,
      "a multi-locale build should read the request locale"
    );
  });

  it("stays a server component", () => {
    assert.ok(
      !/^\s*"use client"/m.test(layout),
      "the root layout must not be a client component or lang would ship late"
    );
  });
});

describe("client-side synchronisation is preserved", () => {
  const htmlLang = read("components/HtmlLang.tsx");

  it("still updates the document language when the locale changes", () => {
    assert.match(htmlLang, /document\.documentElement\.lang\s*=/);
    assert.match(htmlLang, /resolveHtmlLang\(locale\)/);
  });

  it("is mounted by the locale layout", () => {
    const localeLayout = read("app/[locale]/layout.tsx");
    assert.match(localeLayout, /<HtmlLang locale=\{locale\}/);
  });
});
