"use client";

import { useTranslations } from "next-intl";

import { generatePerformanceCsv } from "@/lib/export-csv";
import { AgentTradeResult } from "@/lib/agents/performance";

export interface CsvDownloadAnchor {
  href: string;
  setAttribute: (name: string, value: string) => void;
  click: () => void;
}

export interface CsvDownloadDocument<
  TAnchor extends CsvDownloadAnchor = HTMLAnchorElement,
> {
  createElement: (tagName: "a") => TAnchor;
  body: {
    appendChild: (node: TAnchor) => unknown;
    removeChild: (node: TAnchor) => unknown;
  } | null;
}

export interface CsvDownloadUrlApi {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
}

export interface CsvDownloadEnvironment<
  TAnchor extends CsvDownloadAnchor = HTMLAnchorElement,
> {
  document?: CsvDownloadDocument<TAnchor>;
  urlApi?: CsvDownloadUrlApi;
}

/**
 * Generates a spreadsheet-safe performance CSV, triggers a browser download via
 * a temporary object URL, detaches the anchor element, and always revokes the
 * object URL after the download attempt.
 */
export function triggerPerformanceCsvDownload<
  TAnchor extends CsvDownloadAnchor = HTMLAnchorElement,
>(
  results: AgentTradeResult[],
  filename: string,
  env: CsvDownloadEnvironment<TAnchor> = {},
): void {
  const doc = (env.document ?? document) as CsvDownloadDocument<TAnchor>;
  const urlApi = env.urlApi ?? URL;

  const body = doc.body;
  if (!body) {
    throw new Error("Document body is unavailable for CSV download.");
  }

  const csv = generatePerformanceCsv(results);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = urlApi.createObjectURL(blob);

  try {
    const link = doc.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    body.appendChild(link);
    try {
      link.click();
    } finally {
      body.removeChild(link);
    }
  } finally {
    urlApi.revokeObjectURL(url);
  }
}

export interface CsvDownloadButtonProps {
  /** Settled and active trade results to export as a spreadsheet-safe CSV. */
  results: AgentTradeResult[];
  /** Suggested filename assigned to the temporary anchor `download` attribute. */
  filename: string;
}

/**
 * Localized client button that exports performance results to CSV.
 * Reads its label from the `csvDownload.downloadPerformance` message key and
 * sets `type="button"` so it never submits an enclosing form.
 */
export function CsvDownloadButton({ results, filename }: CsvDownloadButtonProps) {
  const t = useTranslations("csvDownload");
  const download = () => {
    triggerPerformanceCsvDownload(results, filename);
  };

  return (
    <button
      type="button"
      onClick={download}
      className="border border-pv-ink/[0.14] px-4 py-2 font-mono text-[11px] uppercase tracking-wider text-pv-text transition-colors hover:border-pv-emerald/45 hover:text-pv-emerald"
    >
      {t("downloadPerformance")}
    </button>
  );
}
