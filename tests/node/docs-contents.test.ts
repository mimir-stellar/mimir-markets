import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { DOCS_ANCHORS } from "../../components/docs/anchors";

// Check the page against the shared anchor model; rendering is covered by docs-anchors.test.ts.
const SOURCE = readFileSync(
  join(process.cwd(), "app", "[locale]", "docs", "page.tsx"),
  "utf8",
);

function tocIds(): readonly string[] {
  return DOCS_ANCHORS;
}

function renderedIds(): string[] {
  return [...SOURCE.matchAll(/<Section id="([a-z0-9-]+)"/g)].map((m) => m[1]);
}

test("every rendered section appears in the contents", () => {
  const toc = new Set(tocIds());
  for (const id of renderedIds()) {
    assert.ok(toc.has(id), `section "${id}" is rendered but missing from DOCS_ANCHORS`);
  }
});

test("every contents entry has a section to link to", () => {
  const rendered = new Set(renderedIds());
  for (const id of tocIds()) {
    assert.ok(rendered.has(id), `DOCS_ANCHORS lists "${id}" but no section renders it`);
  }
});

test("contents run in the same order as the page", () => {
  // Numbering comes from the TOC index, so a mismatched order shows up as a
  // sidebar that counts 01, 02, 04 while the reader scrolls past 03.
  assert.deepEqual(renderedIds(), tocIds());
});

test("ids are unique", () => {
  const ids = tocIds();
  assert.equal(new Set(ids).size, ids.length, "duplicate id in DOCS_ANCHORS");
});

/**
 * The VS XMTP panel is client-side and rendered on the VS detail page. Internal
 * links must go through the locale-aware Link from @/i18n/navigation so they
 * keep the locale prefix (routing uses localePrefix: "always"). Importing the
 * plain `next/link` Link sends every click through an extra redirect and drops
 * the user's locale once a second locale ships.
 */
const LOCALE_AWARE_LINK_FILES = [
  join(process.cwd(), "components", "xmtp", "VsXmtpPanel.tsx"),
];

test("VS XMTP panel uses the locale-aware Link", () => {
  for (const file of LOCALE_AWARE_LINK_FILES) {
    const source = readFileSync(file, "utf8");
    assert.ok(
      !/from\s+(["'])next\/link\1/.test(source),
      `${file} imports Link from "next/link"; use "@/i18n/navigation" instead to keep the locale prefix`,
    );
    assert.match(
      source,
      /import\s*\{\s*Link\s*\}\s*from\s+(")(?:\.\/i18n\/navigation|@\/i18n\/navigation)\1/,
      `${file} should import { Link } from "@/i18n/navigation"`,
    );
  }
});
