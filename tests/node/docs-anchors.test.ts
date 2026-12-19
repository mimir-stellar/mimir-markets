import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import DocsPage from "../../app/[locale]/docs/page";
import { DOCS_ANCHORS, DOCS_SECTION_TITLES, type DocsAnchor } from "../../components/docs/anchors";
import { DocsSection } from "../../components/docs/DocsSections";

const markup = () => renderToStaticMarkup(createElement(NextIntlClientProvider, {
  locale: "en",
  messages: {},
  timeZone: "UTC",
  children: createElement(DocsPage),
}));

function assertAnchorTargets(html: string) {
  const targets = [...html.matchAll(/<section\b[^>]*\bid="([^"]+)"/g)].map((match) => match[1]);
  const links = [...html.matchAll(/<a\b[^>]*\bhref="#([^"]+)"/g)].map((match) => match[1]);
  assert.ok(links.length > 0, "the docs contents must not be empty");
  for (const id of links) {
    assert.equal(targets.filter((target) => target === id).length, 1, `anchor #${id} must have exactly one section target`);
  }
  return { targets, links };
}

test("desktop and mobile contents link to every rendered docs section in order", () => {
  const { targets, links } = assertAnchorTargets(markup());
  assert.deepEqual(targets, DOCS_ANCHORS);
  assert.deepEqual(links, [...DOCS_ANCHORS, ...DOCS_ANCHORS]);
});

test("the shared anchors preserve existing bookmarks and nonempty titles", () => {
  assert.deepEqual(DOCS_ANCHORS, [
    "what", "why-stellar", "architecture", "flow", "sources", "lifecycle", "oracle",
    "fees", "baskets", "copy-trading", "agents", "byoa", "connect", "stellar-stack",
    "wallets", "lepton", "state-machine", "contract", "custody", "ops", "play", "glossary", "faq",
  ]);
  assert.equal(new Set(DOCS_ANCHORS).size, DOCS_ANCHORS.length);
  for (const id of DOCS_ANCHORS) assert.ok(DOCS_SECTION_TITLES[id].trim());
});

test("the rendered anchor check rejects missing and duplicate section targets", () => {
  const html = markup();
  assert.throws(() => assertAnchorTargets(html.replace('id="faq"', 'id="missing-faq"')), /anchor #faq/);
  assert.throws(() => assertAnchorTargets(`${html}<section id="what"></section>`), /anchor #what/);
});

test("DocsSections renders first and last anchor numbers and preserves custom headings", () => {
  for (const [id, number] of [["what", "01"], ["faq", "23"]] as const) {
    const html = renderToStaticMarkup(createElement(DocsSection, { id, title: "Custom heading", children: null }));
    assert.match(html, new RegExp(`<section id="${id}"`));
    assert.match(html, new RegExp(`>${number}</p>`));
    assert.match(html, />Custom heading<\/h2>/);
  }
});

// A new section cannot silently introduce an ID missing from the shared model.
// @ts-expect-error Unknown section IDs must not satisfy the anchor contract.
const invalidAnchor: DocsAnchor = "not-a-docs-section";
void invalidAnchor;
