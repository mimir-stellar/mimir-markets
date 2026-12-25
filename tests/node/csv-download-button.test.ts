/**
 * Focused coverage for CsvDownloadButton object-URL cleanup, explicit button
 * type, and next-intl localization.
 *
 * Uses synthetic DOM/URL fakes and real message catalogues; no browser,
 * network, or production credentials required.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";

import {
  CsvDownloadButton,
  triggerPerformanceCsvDownload,
  type CsvDownloadAnchor,
  type CsvDownloadDocument,
  type CsvDownloadUrlApi,
} from "../../components/CsvDownloadButton";
import type { AgentTradeResult } from "../../lib/agents/performance";

const ROOT = process.cwd();

function makeResult(overrides: Partial<AgentTradeResult> = {}): AgentTradeResult {
  return {
    claimId: 42,
    role: "challenger",
    stake: 500,
    opposingStake: 500,
    potentialPayout: 1000,
    state: "resolved",
    winnerSide: "creator",
    settledAt: 1_800_000_000_000,
    category: "crypto",
    question: "=SUM(A1:A2)",
    outcome: "lost",
    stakeAtomic: 500n,
    pnlAtomic: -500n,
    ...overrides,
  };
}

interface FakeAnchor extends CsvDownloadAnchor {
  attributes: Record<string, string>;
}

interface FakeEnvOptions {
  nullBody?: boolean;
  createObjectURLThrows?: Error;
  appendChildThrows?: Error;
  clickThrows?: Error;
  removeChildThrows?: Error;
}

function createFakeDownloadEnv(options: FakeEnvOptions = {}) {
  const events: string[] = [];
  const createdBlobs: Blob[] = [];
  const revokedUrls: string[] = [];
  const anchors: FakeAnchor[] = [];
  let urlCounter = 0;

  const urlApi: CsvDownloadUrlApi = {
    createObjectURL(blob: Blob) {
      events.push("createObjectURL");
      if (options.createObjectURLThrows) {
        throw options.createObjectURLThrows;
      }
      createdBlobs.push(blob);
      urlCounter += 1;
      return `blob:mimir-test/${urlCounter}`;
    },
    revokeObjectURL(url: string) {
      events.push(`revokeObjectURL:${url}`);
      revokedUrls.push(url);
    },
  };

  const doc: CsvDownloadDocument<FakeAnchor> = {
    createElement(tagName: "a") {
      assert.equal(tagName, "a");
      events.push("createElement:a");
      const anchor: FakeAnchor = {
        href: "",
        attributes: {},
        setAttribute(name: string, value: string) {
          events.push(`setAttribute:${name}=${value}`);
          this.attributes[name] = value;
        },
        click() {
          events.push("click");
          if (options.clickThrows) {
            throw options.clickThrows;
          }
        },
      };
      anchors.push(anchor);
      return anchor;
    },
    body: options.nullBody
      ? null
      : {
          appendChild(node: FakeAnchor) {
            events.push("appendChild");
            if (options.appendChildThrows) {
              throw options.appendChildThrows;
            }
            return node;
          },
          removeChild(node: FakeAnchor) {
            events.push("removeChild");
            if (options.removeChildThrows) {
              throw options.removeChildThrows;
            }
            return node;
          },
        },
  };

  return { doc, urlApi, events, createdBlobs, revokedUrls, anchors };
}

function loadLocaleMessages(locale: "en" | "es"): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(ROOT, "messages", `${locale}.json`), "utf8"),
  ) as Record<string, unknown>;
}

function renderButton(locale: string, messages: Record<string, unknown>): string {
  return renderToStaticMarkup(
    React.createElement(NextIntlClientProvider, {
      locale,
      messages,
      timeZone: "UTC",
      onError() {
        // Silence expected MISSING_MESSAGE logs in fallback boundary tests.
      },
      getMessageFallback({ namespace, key }) {
        return [namespace, key].filter((part) => part != null).join(".");
      },
      children: React.createElement(CsvDownloadButton, {
        results: [makeResult()],
        filename: "performance-GABC.csv",
      }),
    }),
  );
}

// ── Download lifecycle & URL revocation ───────────────────────────────────────

test("positive: downloads spreadsheet-safe CSV, detaches anchor, and revokes object URL afterwards", async () => {
  const { doc, urlApi, events, createdBlobs, revokedUrls, anchors } =
    createFakeDownloadEnv();

  triggerPerformanceCsvDownload([makeResult()], "performance-GABC.csv", {
    document: doc,
    urlApi,
  });

  assert.deepEqual(events, [
    "createObjectURL",
    "createElement:a",
    "setAttribute:download=performance-GABC.csv",
    "appendChild",
    "click",
    "removeChild",
    "revokeObjectURL:blob:mimir-test/1",
  ]);
  assert.deepEqual(revokedUrls, ["blob:mimir-test/1"]);
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0]?.href, "blob:mimir-test/1");
  assert.equal(anchors[0]?.attributes.download, "performance-GABC.csv");

  assert.equal(createdBlobs.length, 1);
  assert.equal(createdBlobs[0]?.type, "text/csv;charset=utf-8;");
  const csvText = await createdBlobs[0]!.text();
  assert.match(csvText, /^Market ID,Question,/);
  assert.match(csvText, /'=SUM\(A1:A2\)/);
  assert.match(csvText, /,500,-500,/);
});

test("boundary: empty results still produce header-only CSV and revoke the object URL", async () => {
  const { doc, urlApi, createdBlobs, revokedUrls } = createFakeDownloadEnv();

  triggerPerformanceCsvDownload([], "performance-empty.csv", {
    document: doc,
    urlApi,
  });

  assert.deepEqual(revokedUrls, ["blob:mimir-test/1"]);
  const csvText = await createdBlobs[0]!.text();
  assert.equal(csvText.split("\n").length, 1);
  assert.match(csvText, /^Market ID,Question,Category,State,Role,Outcome,/);
});

test("failure: revokes object URL and removes anchor when link.click() throws", () => {
  const boom = new Error("download blocked");
  const { doc, urlApi, events, revokedUrls } = createFakeDownloadEnv({
    clickThrows: boom,
  });

  assert.throws(
    () =>
      triggerPerformanceCsvDownload([makeResult()], "performance-err.csv", {
        document: doc,
        urlApi,
      }),
    boom,
  );

  assert.deepEqual(events, [
    "createObjectURL",
    "createElement:a",
    "setAttribute:download=performance-err.csv",
    "appendChild",
    "click",
    "removeChild",
    "revokeObjectURL:blob:mimir-test/1",
  ]);
  assert.deepEqual(revokedUrls, ["blob:mimir-test/1"]);
});

test("failure: revokes object URL without removing unappended anchor when appendChild throws", () => {
  const boom = new Error("append failed");
  const { doc, urlApi, events, revokedUrls } = createFakeDownloadEnv({
    appendChildThrows: boom,
  });

  assert.throws(
    () =>
      triggerPerformanceCsvDownload([makeResult()], "performance-err.csv", {
        document: doc,
        urlApi,
      }),
    boom,
  );

  assert.deepEqual(events, [
    "createObjectURL",
    "createElement:a",
    "setAttribute:download=performance-err.csv",
    "appendChild",
    "revokeObjectURL:blob:mimir-test/1",
  ]);
  assert.deepEqual(revokedUrls, ["blob:mimir-test/1"]);
});

test("failure: still revokes object URL when removeChild throws", () => {
  const boom = new Error("detach failed");
  const { doc, urlApi, revokedUrls } = createFakeDownloadEnv({
    removeChildThrows: boom,
  });

  assert.throws(
    () =>
      triggerPerformanceCsvDownload([makeResult()], "performance-err.csv", {
        document: doc,
        urlApi,
      }),
    boom,
  );

  assert.deepEqual(revokedUrls, ["blob:mimir-test/1"]);
});

test("failure: fails before creating or revoking an object URL when document.body is unavailable", () => {
  const { doc, urlApi, events, revokedUrls } = createFakeDownloadEnv({
    nullBody: true,
  });

  assert.throws(
    () =>
      triggerPerformanceCsvDownload([makeResult()], "performance-err.csv", {
        document: doc,
        urlApi,
      }),
    /Document body is unavailable/,
  );

  assert.deepEqual(events, []);
  assert.deepEqual(revokedUrls, []);
});

test("failure: does not call revokeObjectURL when createObjectURL itself throws", () => {
  const boom = new Error("blob urls unsupported");
  const { doc, urlApi, revokedUrls } = createFakeDownloadEnv({
    createObjectURLThrows: boom,
  });

  assert.throws(
    () =>
      triggerPerformanceCsvDownload([makeResult()], "performance-err.csv", {
        document: doc,
        urlApi,
      }),
    boom,
  );

  assert.deepEqual(revokedUrls, []);
});

// ── Button type & message catalogue localization ──────────────────────────────

test("rendered button has explicit type='button' and reads English label from messages/en.json", () => {
  const html = renderButton("en", loadLocaleMessages("en"));

  assert.match(html, /<button\b[^>]*\btype="button"[^>]*>/);
  assert.match(html, />Download Performance CSV<\/button>$/);
});

test("rendered button localizes label from messages/es.json", () => {
  const html = renderButton("es", loadLocaleMessages("es"));

  assert.match(html, /<button\b[^>]*\btype="button"[^>]*>/);
  assert.match(html, />Descargar CSV de rendimiento<\/button>$/);
  assert.doesNotMatch(html, /Download Performance CSV/);
});

test("rendered button uses provided catalogue override instead of hard-coded text", () => {
  const html = renderButton("en", {
    csvDownload: {
      downloadPerformance: "Export CSV Snapshot",
    },
  });

  assert.match(html, /<button\b[^>]*\btype="button"[^>]*>Export CSV Snapshot<\/button>/);
});

test("boundary: missing catalogue key degrades via next-intl fallback rather than hard-coded English", () => {
  const html = renderButton("en", {});

  assert.match(
    html,
    /<button\b[^>]*\btype="button"[^>]*>csvDownload\.downloadPerformance<\/button>/,
  );
  assert.doesNotMatch(html, /Download Performance CSV/);
});

test("regression: CsvDownloadButton source has no hard-coded English label and wires revokeObjectURL", () => {
  const source = readFileSync(join(ROOT, "components", "CsvDownloadButton.tsx"), "utf8");

  assert.equal(source.includes("Download Performance CSV"), false);
  assert.match(source, /useTranslations\("csvDownload"\)/);
  assert.match(source, /type="button"/);
  assert.match(source, /revokeObjectURL\(/);

  const en = loadLocaleMessages("en") as { csvDownload?: Record<string, unknown> };
  const es = loadLocaleMessages("es") as { csvDownload?: Record<string, unknown> };
  assert.equal(en.csvDownload?.downloadPerformance, "Download Performance CSV");
  assert.equal(typeof es.csvDownload?.downloadPerformance, "string");
  assert.notEqual(
    es.csvDownload?.downloadPerformance,
    en.csvDownload?.downloadPerformance,
  );
});
