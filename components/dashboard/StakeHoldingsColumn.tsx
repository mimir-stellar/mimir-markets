"use client";

import { useState, useMemo, useEffect, type ReactNode } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { ChevronDown } from "lucide-react";
import {
  DASHBOARD_STAKE_HOLDING_IDS,
  DASHBOARD_STAKE_HOLDING_META,
  dashboardStakeHoldingDetailHref,
  getDashboardHoldingFooterPoolPill,
  type DashboardStakeHoldingId,
} from "@/lib/dashboardStakeHoldingsMock";
import {
  DASHBOARD_EXPOSURE_LOAD_MORE,
  DASHBOARD_EXPOSURE_PAGE_SIZE,
  DASHBOARD_EXPOSURE_PAGE_SIZE_MAX,
  summarizeDashboardFilteredExposure,
} from "@/lib/dashboardUiPolicy";
import {
  type VSData,
  didUserLoseVS,
  didUserWinVS,
  getVSChallengerCount,
  getVSTotalPot,
  getVSUserWinAmount,
  hasVSWinner,
  isVSPrivate,
} from "@/lib/contract";
import { isSampleVsIdForXmtp } from "@/lib/xmtp/vs-chat-eligibility";
import {
  DASHBOARD_CARD_SURFACE,
  DASHBOARD_SKELETON_ROW,
  DASHBOARD_STAT_CELL_SURFACE,
  DASHBOARD_SURFACE_DASHED,
  DASHBOARD_SURFACE_MUTED,
} from "@/lib/dashboardSurface";
import type { DashboardFilteredExposureSummary } from "@/lib/dashboardUiPolicy";

// ── Shared easing ─────────────────────────────────────────────────────────────
const ease = [0.25, 0.1, 0.25, 1] as const;

// ── Public types ──────────────────────────────────────────────────────────────

/**
 * Discriminated key for the currently-open accordion row.
 *
 * - `mock:<id>` — demo holding row (DashboardStakeHoldingId)
 * - `vs:<id>`   — real on-chain VS row (numeric id)
 */
export type StakeHoldingOpenKey =
  | `mock:${DashboardStakeHoldingId}`
  | `vs:${number}`;

// ── Internal helpers ──────────────────────────────────────────────────────────

/** Translated fields searched when filtering demo holding rows. */
const HOLDING_SEARCH_FIELDS = [
  "title",
  "meta",
  "bodyLead",
  "body",
  "stake",
  "winEstimate",
  "returnMultiple",
] as const;

function holdingMatchesDashboardSearch(
  id: DashboardStakeHoldingId,
  rawQuery: string,
  t: (key: string) => string,
): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const meta = DASHBOARD_STAKE_HOLDING_META[id];
  const parts = [
    id,
    meta.visibility,
    String(meta.participantCount),
    meta.maxParticipants != null ? String(meta.maxParticipants) : "",
    t(`holdings.status.${meta.status}` as never),
    ...HOLDING_SEARCH_FIELDS.map((field) =>
      t(`holdings.items.${id}.${field}` as never),
    ),
    t("holdings.visibilityPublic"),
    t("holdings.visibilityPrivate"),
    t("holdings.poolPill.closed"),
  ];
  return parts.some((p) => p.toLowerCase().includes(q));
}

/** Mismo trazo que `public/icons/verify.svg`, con `currentColor`. */
function StakeHoldingVerifyIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden
    >
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M20.5615 9.21958L22.4215 11.3396C22.7515 11.7196 22.7515 12.2796 22.4115 12.6396L20.5515 14.7596L20.8115 17.5696C20.8615 18.0696 20.5315 18.5296 20.0415 18.6396L17.2815 19.2696L15.8415 21.6996C15.5915 22.1296 15.0515 22.3096 14.5915 22.1096L12.0015 20.9996L9.41148 22.1296C8.94148 22.3296 8.41148 22.1496 8.15148 21.7196L6.71148 19.2996L3.95148 18.6696C3.47148 18.5596 3.13148 18.0996 3.18148 17.5996L3.44148 14.7796L1.58148 12.6596C1.25148 12.2796 1.25148 11.7196 1.58148 11.3396L3.44148 9.20958L3.18148 6.40958C3.13148 5.89958 3.47148 5.44958 3.96148 5.33958L6.71148 4.71958L8.16148 2.29958C8.41148 1.86958 8.95148 1.68958 9.41148 1.88958L12.0015 2.99958L14.6015 1.86958C15.0615 1.66958 15.5915 1.84958 15.8515 2.27958L17.2915 4.70958L20.0515 5.33958C20.5315 5.44958 20.8715 5.90958 20.8215 6.40958L20.5615 9.21958ZM7.5 12.6196L10.09 15.2096C10.48 15.5996 11.12 15.5996 11.5 15.2096L16.5 10.7096C16.89 10.3196 16.89 9.59958 16.5 9.20958C16.11 8.81958 15.39 8.81958 15 9.20958L10.8 13.0896L8.91 11.2096C8.52 10.8196 7.89 10.8196 7.5 11.2096C7.11 11.5996 7.11 12.2296 7.5 12.6196Z"
        fill="currentColor"
      />
    </svg>
  );
}

// ── Demo holding row ──────────────────────────────────────────────────────────

function StakeHoldingRow({
  id,
  isOpen,
  onToggle,
}: {
  id: DashboardStakeHoldingId;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const t = useTranslations("dashboard");
  const tCat = useTranslations("categories");
  const tDetail = useTranslations("vsDetail");
  const base = `holdings.items.${id}` as const;
  const panelId = `holding-panel-${id}`;
  const buttonId = `holding-trigger-${id}`;
  const detailHref = dashboardStakeHoldingDetailHref[id];
  const meta = DASHBOARD_STAKE_HOLDING_META[id];
  const marketLabel = tDetail(`marketTypes.${meta.marketType}` as never);
  const oddsLabel = tDetail(`oddsModes.${meta.oddsMode}` as never);
  const footerPoolPill = getDashboardHoldingFooterPoolPill(meta);
  const participantsLine =
    meta.visibility === "private" && meta.maxParticipants != null
      ? t("holdings.footerParticipantsCapped", {
          current: meta.participantCount,
          max: meta.maxParticipants,
        })
      : t("holdings.footerParticipants", { count: meta.participantCount });
  const visibilityLine =
    meta.visibility === "private"
      ? t("holdings.visibilityPrivate")
      : t("holdings.visibilityPublic");

  return (
    <div className={DASHBOARD_CARD_SURFACE}>
      <div className="flex items-stretch gap-3 px-3 sm:gap-4 sm:px-4">
        <div className="flex shrink-0 items-center justify-center self-center py-3 sm:py-4">
          <StakeHoldingVerifyIcon className="h-9 w-9 text-pv-emerald sm:h-10 sm:w-10" />
        </div>
        <button
          id={buttonId}
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 pr-3 text-left sm:py-4 sm:pr-4"
        >
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-[13px] font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-sm">
              {t(`${base}.title` as never)}
            </h3>
            <p className="mt-1 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-pv-muted sm:text-[11px]">
              {t(`${base}.meta` as never)}
            </p>
          </div>
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-pv-ink/[0.08] bg-pv-ink/[0.04] text-pv-muted transition-[transform,color,border-color] duration-300 ${
              isOpen ? "text-pv-emerald border-pv-emerald/25" : ""
            }`}
          >
            <ChevronDown
              size={18}
              className={`transition-transform duration-300 ${isOpen ? "-rotate-180" : ""}`}
              aria-hidden
            />
          </span>
        </button>
      </div>

      <AnimatePresence initial={false}>
        {isOpen ? (
          <motion.div
            id={panelId}
            role="region"
            aria-labelledby={buttonId}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.28, ease }}
            className="overflow-hidden border-t border-pv-ink/[0.08]"
          >
            <div className="space-y-4 px-3 pb-4 pt-3 sm:space-y-5 sm:px-4 sm:pb-5 sm:pt-4">
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label={t("holdings.chipsGroupAria")}
              >
                <span className="inline-flex shrink-0 items-center rounded-md border border-pv-ink/[0.1] bg-pv-ink/[0.03] px-2 py-1 font-display text-[10px] font-bold uppercase tracking-[0.12em] text-pv-text">
                  {tCat(meta.categoryId)}
                </span>
                <span className="inline-flex min-w-0 items-center rounded-md bg-pv-ink/[0.03] px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-pv-muted ring-1 ring-pv-ink/[0.1]">
                  {meta.idCode}
                </span>
              </div>

              <div className="flex flex-col gap-2 border-b border-pv-ink/[0.06] pb-4 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-6 sm:gap-y-1">
                <p className="min-w-0 flex-1 sm:max-w-[14rem]">
                  <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                    {t("holdings.marketTypeShort")}
                  </span>
                  <span className="mt-0.5 block font-display text-xs font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-[13px]">
                    {marketLabel}
                  </span>
                </p>
                <p className="min-w-0 flex-1 sm:max-w-[14rem]">
                  <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                    {t("holdings.oddsModeShort")}
                  </span>
                  <span className="mt-0.5 block font-display text-xs font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-[13px]">
                    {oddsLabel}
                  </span>
                </p>
              </div>

              <div className="space-y-2 text-left">
                <p className="text-sm font-semibold leading-snug text-pv-text sm:text-[15px] sm:leading-relaxed">
                  {t(`${base}.bodyLead` as never)}
                </p>
                <p className="text-xs leading-relaxed text-pv-muted sm:text-[13px]">
                  {t(`${base}.body` as never)}
                </p>
              </div>

              <div>
                <p className="mb-2 font-display text-[10px] font-bold uppercase tracking-[0.2em] text-pv-muted sm:mb-3 sm:text-[11px] sm:tracking-[0.22em]">
                  {t("holdings.positionSummaryLabel")}
                </p>
                <div className="grid w-full max-w-xl grid-cols-1 gap-2 sm:max-w-2xl sm:grid-cols-3 sm:gap-2.5">
                  <div className={DASHBOARD_STAT_CELL_SURFACE}>
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.yourStake")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-text sm:text-base">
                      {t(`${base}.stake` as never)}
                    </span>
                  </div>
                  <div
                    className={`${DASHBOARD_STAT_CELL_SURFACE} border-pv-emerald/20 bg-pv-emerald/[0.06]`}
                  >
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.winEstimate")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-emerald sm:text-base">
                      {t(`${base}.winEstimate` as never)}
                    </span>
                  </div>
                  <div className={DASHBOARD_STAT_CELL_SURFACE}>
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.returnMultiple")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-text sm:text-base">
                      {t(`${base}.returnMultiple` as never)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="flex flex-col gap-3 border-t border-pv-ink/[0.06] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4 sm:py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 sm:gap-x-4">
          {footerPoolPill === "live" ? (
            <span className="inline-flex items-center gap-1.5 rounded border border-pv-emerald/25 bg-pv-emerald/[0.08] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-emerald sm:text-[10px]">
              <span className="relative flex h-2 w-2 shrink-0" aria-hidden>
                <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full bg-pv-emerald/50 opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-pv-emerald" />
              </span>
              {t("holdings.status.accepted")}
            </span>
          ) : footerPoolPill === "open" ? (
            <span className="inline-flex items-center rounded border border-pv-ink/[0.12] bg-pv-ink/[0.04] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
              {t("holdings.status.open")}
            </span>
          ) : footerPoolPill === "closed" ? (
            <span className="inline-flex items-center rounded border border-pv-gold/30 bg-pv-gold/[0.08] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-gold sm:text-[10px]">
              {t("holdings.poolPill.closed")}
            </span>
          ) : (
            <span className="inline-flex items-center rounded border border-pv-ink/[0.1] bg-pv-ink/[0.04] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
              {t("holdings.status.resolved")}
            </span>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-4">
            <span className="font-mono text-[10px] font-semibold tabular-nums text-pv-text sm:text-[11px]">
              {participantsLine}
            </span>
            <span className="inline-flex items-center rounded border border-pv-ink/[0.1] bg-pv-ink/[0.03] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-text sm:text-[10px]">
              {visibilityLine}
            </span>
            <span className="inline-flex items-center rounded border border-pv-ink/[0.14] bg-pv-ink/[0.04] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
              {t("holdings.demoBadge")}
            </span>
          </div>
        </div>
        <Link
          href={detailHref}
          className="shrink-0 self-end font-display text-[10px] font-bold uppercase tracking-[0.18em] text-pv-emerald transition-colors hover:text-pv-emerald/90 focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pv-emerald/40 focus-visible:ring-offset-2 focus-visible:ring-offset-pv-surface sm:self-auto sm:text-[11px]"
        >
          {t("holdings.viewDetails")}
        </Link>
      </div>
    </div>
  );
}

// ── VS row helpers ────────────────────────────────────────────────────────────

function vsRowInsetPresenceClass(
  vs: VSData,
  viewerAddress?: string | null,
): string {
  if (vs.state === "cancelled") {
    return "shadow-[inset_3px_0_0_0_rgba(255,255,255,0.2)]";
  }
  if (vs.state !== "resolved" || !viewerAddress) return "";
  if (didUserWinVS(vs, viewerAddress)) {
    return "shadow-[inset_3px_0_0_0_rgba(51,79,169,0.72)]";
  }
  if (didUserLoseVS(vs, viewerAddress)) {
    return "shadow-[inset_3px_0_0_0_rgba(248,113,113,0.52)]";
  }
  if (!hasVSWinner(vs)) {
    return "shadow-[inset_3px_0_0_0_rgba(251,191,36,0.45)]";
  }
  return "";
}

function SettlementTeaser({
  vs,
  viewerAddress,
  detailHref,
}: {
  vs: VSData;
  viewerAddress?: string | null;
  detailHref: string;
}) {
  const t = useTranslations("dashboard");
  const linkClass =
    "mt-2 inline-flex font-display text-[10px] font-bold uppercase tracking-[0.16em] text-pv-emerald transition-colors hover:text-pv-emerald/90 focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pv-emerald/40 focus-visible:ring-offset-2 focus-visible:ring-offset-pv-surface sm:text-[11px]";

  if (vs.state === "cancelled") {
    return (
      <div className="rounded-md border border-pv-ink/[0.08] bg-pv-ink/[0.04] px-3 py-2.5 sm:px-4 sm:py-3">
        <p className="font-mono text-[10px] leading-relaxed text-pv-muted sm:text-[11px]">
          {t("holdings.settlementTeaserCancelled")}
        </p>
        <Link href={detailHref} className={linkClass}>
          {t("holdings.settlementDetailsCta")}
        </Link>
      </div>
    );
  }

  if (vs.state !== "resolved" || !viewerAddress) {
    return null;
  }

  if (didUserWinVS(vs, viewerAddress)) {
    const amount = getVSUserWinAmount(vs, viewerAddress);
    return (
      <div className="rounded-md border border-pv-emerald/25 bg-pv-emerald/[0.06] px-3 py-2.5 sm:px-4 sm:py-3">
        <p className="font-mono text-[10px] leading-relaxed text-pv-text sm:text-[11px]">
          {t("holdings.settlementTeaserWon", { amount: String(amount) })}
        </p>
        <Link href={detailHref} className={linkClass}>
          {t("holdings.settlementDetailsCta")}
        </Link>
      </div>
    );
  }

  if (didUserLoseVS(vs, viewerAddress)) {
    return (
      <div className="rounded-md border border-red-400/20 bg-red-400/[0.06] px-3 py-2.5 sm:px-4 sm:py-3">
        <p className="font-mono text-[10px] leading-relaxed text-pv-muted sm:text-[11px]">
          {t("holdings.settlementTeaserLost")}
        </p>
        <Link href={detailHref} className={linkClass}>
          {t("holdings.settlementDetailsCta")}
        </Link>
      </div>
    );
  }

  if (!hasVSWinner(vs)) {
    return (
      <div className="rounded-md border border-amber-400/25 bg-amber-400/[0.06] px-3 py-2.5 sm:px-4 sm:py-3">
        <p className="font-mono text-[10px] leading-relaxed text-pv-muted sm:text-[11px]">
          {t("holdings.settlementTeaserNoVerdict")}
        </p>
        <Link href={detailHref} className={linkClass}>
          {t("holdings.settlementDetailsCta")}
        </Link>
      </div>
    );
  }

  return null;
}

// ── Live on-chain VS row ──────────────────────────────────────────────────────

function StakeHoldingVSRow({
  vs,
  isOpen,
  onToggle,
  viewerAddress,
}: {
  vs: VSData;
  isOpen: boolean;
  onToggle: () => void;
  viewerAddress?: string | null;
}) {
  const reduceMotion = useReducedMotion();
  const t = useTranslations("dashboard");
  const tCat = useTranslations("categories");
  const tDetail = useTranslations("vsDetail");

  const marketLabel = vs.market_type
    ? tDetail(`marketTypes.${vs.market_type}` as never)
    : "";
  const oddsLabel = vs.odds_mode
    ? tDetail(`oddsModes.${vs.odds_mode}` as never)
    : "";

  const createdAtDate =
    typeof vs.deadline === "number" && vs.deadline > 0
      ? new Date(vs.deadline * 1000)
      : null;
  const localDeadlineStamp = createdAtDate
    ? new Intl.DateTimeFormat(undefined, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZoneName: "short",
      }).format(createdAtDate)
    : "";
  const metaLine = createdAtDate
    ? `${tCat(vs.category as never)} — ${localDeadlineStamp}`
    : tCat(vs.category as never);

  const participantCount = 1 + getVSChallengerCount(vs);
  const isPrivate = isVSPrivate(vs);

  const idLabel = `#${vs.id}`;
  const titleLine = vs.question?.trim()
    ? vs.question
    : isPrivate
      ? t("holdings.vsTitlePrivate", { id: idLabel })
      : t("holdings.vsTitleOpen", { id: idLabel });

  const footerStatusLabel =
    vs.state === "cancelled"
      ? t("holdings.status.cancelled")
      : vs.state === "accepted"
        ? t("holdings.status.accepted")
        : vs.state === "open"
          ? t("holdings.status.open")
          : t("holdings.status.resolved");

  let outcomeBadge: ReactNode = null;
  if (vs.state === "cancelled") {
    outcomeBadge = (
      <span className="inline-flex items-center rounded border border-pv-ink/[0.18] bg-pv-ink/[0.05] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
        {t("holdings.outcomeCancelled")}
      </span>
    );
  } else if (vs.state === "resolved" && viewerAddress) {
    if (didUserWinVS(vs, viewerAddress)) {
      outcomeBadge = (
        <span className="inline-flex items-center rounded border border-pv-emerald/35 bg-pv-emerald/10 px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-emerald sm:text-[10px]">
          {t("holdings.outcomeWon")}
        </span>
      );
    } else if (didUserLoseVS(vs, viewerAddress)) {
      outcomeBadge = (
        <span className="inline-flex items-center rounded border border-red-400/35 bg-red-400/10 px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-red-300 sm:text-[10px]">
          {t("holdings.outcomeLost")}
        </span>
      );
    } else if (!hasVSWinner(vs)) {
      outcomeBadge = (
        <span className="inline-flex items-center rounded border border-amber-400/35 bg-amber-400/10 px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-amber-200/90 sm:text-[10px]">
          {t("holdings.outcomeSettledNeutral")}
        </span>
      );
    }
  }

  const verifyIconClass =
    vs.state === "cancelled"
      ? "h-9 w-9 text-pv-muted sm:h-10 sm:w-10"
      : vs.state === "resolved" &&
          viewerAddress &&
          didUserLoseVS(vs, viewerAddress)
        ? "h-9 w-9 text-red-400/75 sm:h-10 sm:w-10"
        : "h-9 w-9 text-pv-emerald sm:h-10 sm:w-10";

  const maxChallengers =
    typeof vs.max_challengers === "number" && vs.max_challengers > 0
      ? vs.max_challengers
      : null;
  const maxParticipants = maxChallengers != null ? 1 + maxChallengers : null;
  const participantsLine =
    isPrivate && maxParticipants != null
      ? t("holdings.footerParticipantsCapped", {
          current: participantCount,
          max: maxParticipants,
        })
      : t("holdings.footerParticipants", { count: participantCount });

  const visibilityLine = isPrivate
    ? t("holdings.visibilityPrivate")
    : t("holdings.visibilityPublic");

  // Amounts from exact atomic values: creator_stake is display USDC (integer
  // whole units decoded from 7-decimal contract atoms via unitsToUsdc).
  const userStake =
    typeof vs.creator_stake === "number" && vs.creator_stake > 0
      ? vs.creator_stake
      : vs.stake_amount;
  const totalPot = getVSTotalPot(vs);
  const winEstimate = totalPot;
  const returnMultiple =
    userStake > 0 ? Math.round((winEstimate / userStake) * 100) / 100 : 0;

  const stakeDisplay = `${userStake} USDC`;
  const winEstimateDisplay = `${winEstimate} USDC`;
  const returnMultipleDisplay =
    returnMultiple > 0 ? `${returnMultiple.toFixed(2)}×` : "—";

  const panelId = `holding-vs-panel-${vs.id}`;
  const buttonId = `holding-vs-trigger-${vs.id}`;
  const detailHref = `/vs/${vs.id}`;

  return (
    <div
      className={`${DASHBOARD_CARD_SURFACE} ${vsRowInsetPresenceClass(vs, viewerAddress)}`}
    >
      <div className="flex items-stretch gap-3 px-3 sm:gap-4 sm:px-4">
        <div className="flex shrink-0 items-center justify-center self-center py-3 sm:py-4">
          <StakeHoldingVerifyIcon className={verifyIconClass} />
        </div>
        <button
          id={buttonId}
          type="button"
          aria-expanded={isOpen}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-w-0 flex-1 items-center justify-between gap-3 py-3 pr-3 text-left sm:py-4 sm:pr-4"
        >
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-[13px] font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-sm">
              {titleLine}
            </h3>
            <p className="mt-1 font-mono text-[10px] font-medium uppercase tracking-[0.12em] text-pv-muted sm:text-[11px]">
              {metaLine}
            </p>
          </div>
          <span
            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-pv-ink/[0.08] bg-pv-ink/[0.04] text-pv-muted transition-[transform,color,border-color] duration-300 ${
              isOpen ? "text-pv-emerald border-pv-emerald/25" : ""
            }`}
          >
            <ChevronDown
              size={18}
              className={`transition-transform duration-300 ${
                isOpen ? "-rotate-180" : ""
              }`}
              aria-hidden
            />
          </span>
        </button>
      </div>

      <AnimatePresence initial={false}>
        {isOpen ? (
          <motion.div
            id={panelId}
            role="region"
            aria-labelledby={buttonId}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: reduceMotion ? 0 : 0.28, ease }}
            className="overflow-hidden border-t border-pv-ink/[0.08]"
          >
            <div className="space-y-4 px-3 pb-4 pt-3 sm:space-y-5 sm:px-4 sm:pb-5 sm:pt-4">
              <div
                className="flex flex-wrap items-center gap-2"
                role="group"
                aria-label={t("holdings.chipsGroupAria")}
              >
                <span className="inline-flex shrink-0 items-center rounded-md border border-pv-ink/[0.1] bg-pv-ink/[0.03] px-2 py-1 font-display text-[10px] font-bold uppercase tracking-[0.12em] text-pv-text">
                  {tCat(vs.category as never)}
                </span>
                <span className="inline-flex min-w-0 items-center rounded-md bg-pv-ink/[0.03] px-2 py-1 font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-pv-muted ring-1 ring-pv-ink/[0.1]">
                  ID #{vs.id}
                </span>
              </div>

              {vs.state === "cancelled" || vs.state === "resolved" ? (
                <SettlementTeaser
                  vs={vs}
                  viewerAddress={viewerAddress}
                  detailHref={detailHref}
                />
              ) : null}

              <div className="flex flex-col gap-2 border-b border-pv-ink/[0.06] pb-4 sm:flex-row sm:flex-wrap sm:items-baseline sm:gap-x-6 sm:gap-y-1">
                <p className="min-w-0 flex-1 sm:max-w-[14rem]">
                  <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                    {t("holdings.marketTypeShort")}
                  </span>
                  <span className="mt-0.5 block font-display text-xs font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-[13px]">
                    {marketLabel}
                  </span>
                </p>
                <p className="min-w-0 flex-1 sm:max-w-[14rem]">
                  <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                    {t("holdings.oddsModeShort")}
                  </span>
                  <span className="mt-0.5 block font-display text-xs font-bold uppercase leading-snug tracking-tight text-pv-text sm:text-[13px]">
                    {oddsLabel}
                  </span>
                </p>
              </div>

              <div className="space-y-2 text-left">
                <p className="text-sm font-semibold leading-snug text-pv-text sm:text-[15px] sm:leading-relaxed">
                  {vs.creator_position}
                </p>
                <p className="text-xs leading-relaxed text-pv-muted sm:text-[13px]">
                  {vs.opponent_position}
                </p>
              </div>

              <div>
                <p className="mb-2 font-display text-[10px] font-bold uppercase tracking-[0.2em] text-pv-muted sm:mb-3 sm:text-[11px] sm:tracking-[0.22em]">
                  {t("holdings.positionSummaryLabel")}
                </p>
                <div className="grid w-full max-w-xl grid-cols-1 gap-2 sm:max-w-2xl sm:grid-cols-3 sm:gap-2.5">
                  <div className={DASHBOARD_STAT_CELL_SURFACE}>
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.yourStake")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-text sm:text-base">
                      {stakeDisplay}
                    </span>
                  </div>
                  <div
                    className={`${DASHBOARD_STAT_CELL_SURFACE} border-pv-emerald/20 bg-pv-emerald/[0.06]`}
                  >
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.winEstimate")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-emerald sm:text-base">
                      {winEstimateDisplay}
                    </span>
                  </div>
                  <div className={DASHBOARD_STAT_CELL_SURFACE}>
                    <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-pv-muted">
                      {t("holdings.returnMultiple")}
                    </span>
                    <span className="mt-1 block font-mono text-sm font-bold tabular-nums text-pv-text sm:text-base">
                      {returnMultipleDisplay}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="flex flex-col gap-3 border-t border-pv-ink/[0.06] px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-4 sm:py-3">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2 sm:gap-x-4">
          <span className="inline-flex items-center rounded border border-pv-ink/[0.12] bg-pv-ink/[0.04] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
            {footerStatusLabel}
          </span>
          {outcomeBadge}
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 sm:gap-x-4">
            <span className="font-mono text-[10px] font-semibold tabular-nums text-pv-text sm:text-[11px]">
              {participantsLine}
            </span>
            <span className="inline-flex items-center rounded border border-pv-ink/[0.1] bg-pv-ink/[0.03] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-text sm:text-[10px]">
              {visibilityLine}
            </span>
            {isSampleVsIdForXmtp(vs.id) ? (
              <span className="inline-flex items-center rounded border border-pv-ink/[0.14] bg-pv-ink/[0.04] px-2 py-0.5 font-display text-[9px] font-bold uppercase tracking-[0.14em] text-pv-muted sm:text-[10px]">
                {t("holdings.demoVsBadge")}
              </span>
            ) : null}
          </div>
        </div>
        <Link
          href={detailHref}
          className="shrink-0 self-start font-display text-[10px] font-bold uppercase tracking-[0.18em] text-pv-emerald transition-colors hover:text-pv-emerald/90 focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pv-emerald/40 focus-visible:ring-offset-2 focus-visible:ring-offset-pv-surface sm:self-auto sm:text-[11px]"
        >
          {t("holdings.viewDetails")}
        </Link>
      </div>
    </div>
  );
}

// ── Skeleton ──────────────────────────────────────────────────────────────────

function ExposureListSkeleton({ count }: { count: number }) {
  return (
    <>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className={`h-[4.5rem] animate-pulse ${DASHBOARD_SKELETON_ROW} motion-reduce:animate-none motion-reduce:opacity-90 sm:h-[5rem]`}
          aria-hidden
        />
      ))}
    </>
  );
}

// ── Summary strip ─────────────────────────────────────────────────────────────

function FilteredExposureSummaryStrip({
  summary,
}: {
  summary: DashboardFilteredExposureSummary;
}) {
  const t = useTranslations("dashboard");
  const sep = (
    <span className="text-pv-muted/40" aria-hidden>
      {" "}
      ·{" "}
    </span>
  );

  return (
    <div
      role="region"
      aria-label={t("holdings.exposureSummaryBarAria")}
      className={`mb-3 flex flex-wrap items-baseline gap-x-0.5 ${DASHBOARD_SURFACE_MUTED} px-3 py-2 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] text-pv-muted sm:text-[11px]`}
    >
      <span className="tabular-nums text-pv-text">
        {t("holdings.exposureSummaryOpen", { count: summary.openCount })}
      </span>
      {sep}
      <span className="tabular-nums text-pv-text">
        {t("holdings.exposureSummaryLive", { count: summary.liveCount })}
      </span>
      {sep}
      <span className="tabular-nums text-pv-text">
        {t("holdings.exposureSummaryClosed", { count: summary.closedCount })}
      </span>
      {summary.genAtRisk > 0 ? (
        <>
          {sep}
          <span className="tabular-nums text-pv-emerald">
            {t("holdings.exposureSummaryAtRisk", {
              amount: String(Math.round(summary.genAtRisk)),
            })}
          </span>
        </>
      ) : null}
    </div>
  );
}

// ── StakeHoldingsColumn (exported) ────────────────────────────────────────────

export interface StakeHoldingsColumnProps {
  openKey: StakeHoldingOpenKey | null;
  setOpenKey: (key: StakeHoldingOpenKey | null) => void;
  headerExtra?: ReactNode;
  stakeHoldingsSearchQuery: string;
  filteredVsList: VSData[];
  showStakeHoldingsMocks: boolean;
  exposureFilterKey: string;
  onResetFilters: () => void;
  totalDuelsCount: number;
  /** Primera carga sin snapshot aún: esqueleto y sin mocks ni "vacío". */
  exposureLoading: boolean;
  /** Revalidación con datos en pantalla: atenuar lista y marcar busy. */
  exposureRefreshing: boolean;
  viewerAddress?: string | null;
  /** Carga incremental explícita (fuente de verdad: lista filtrada del padre). */
  onLoadMoreExposure?: (nextCount: number) => void;
}

export function StakeHoldingsColumn({
  openKey,
  setOpenKey,
  headerExtra,
  stakeHoldingsSearchQuery,
  filteredVsList,
  showStakeHoldingsMocks,
  exposureFilterKey,
  onResetFilters,
  totalDuelsCount,
  exposureLoading,
  exposureRefreshing,
  viewerAddress,
  onLoadMoreExposure,
}: StakeHoldingsColumnProps) {
  const t = useTranslations("dashboard");

  const isInitialExposureLoad = exposureLoading && totalDuelsCount === 0;

  const [visibleVsCount, setVisibleVsCount] = useState(DASHBOARD_EXPOSURE_PAGE_SIZE);

  const safeVisibleVsCount = useMemo(() => {
    const max = Math.max(DASHBOARD_EXPOSURE_PAGE_SIZE, DASHBOARD_EXPOSURE_PAGE_SIZE_MAX);
    if (!Number.isFinite(visibleVsCount) || visibleVsCount <= 0)
      return DASHBOARD_EXPOSURE_PAGE_SIZE;
    return Math.min(Math.floor(visibleVsCount), max);
  }, [visibleVsCount]);

  useEffect(() => {
    setVisibleVsCount(DASHBOARD_EXPOSURE_PAGE_SIZE);
  }, [exposureFilterKey]);

  const visibleVsSlice = useMemo(
    () => filteredVsList.slice(0, safeVisibleVsCount),
    [filteredVsList, safeVisibleVsCount],
  );

  const hasMoreVs = filteredVsList.length > safeVisibleVsCount;

  const handleLoadMore = () => {
    const next = Math.min(
      safeVisibleVsCount + DASHBOARD_EXPOSURE_LOAD_MORE,
      filteredVsList.length,
    );
    setVisibleVsCount(next);
    onLoadMoreExposure?.(next);
  };

  const exposureSummary = useMemo(
    () => summarizeDashboardFilteredExposure(filteredVsList, viewerAddress),
    [filteredVsList, viewerAddress],
  );

  const visibleHoldingIds = useMemo(
    () =>
      DASHBOARD_STAKE_HOLDING_IDS.filter((id) =>
        holdingMatchesDashboardSearch(id, stakeHoldingsSearchQuery, t),
      ),
    [stakeHoldingsSearchQuery, t],
  );

  useEffect(() => {
    if (openKey?.startsWith("mock:")) {
      const id = openKey.slice("mock:".length) as DashboardStakeHoldingId;
      if (!visibleHoldingIds.includes(id)) {
        setOpenKey(null);
      }
    }
  }, [openKey, visibleHoldingIds, setOpenKey]);

  const mockSearchEmpty =
    !isInitialExposureLoad &&
    stakeHoldingsSearchQuery.trim().length > 0 &&
    visibleHoldingIds.length === 0;

  const noVsMatchFilters =
    !isInitialExposureLoad &&
    filteredVsList.length === 0 &&
    totalDuelsCount > 0 &&
    !mockSearchEmpty;

  const noDuelsAtAll =
    !isInitialExposureLoad &&
    filteredVsList.length === 0 &&
    totalDuelsCount === 0 &&
    !showStakeHoldingsMocks;

  const mockOnlySearchEmpty =
    !isInitialExposureLoad &&
    mockSearchEmpty &&
    showStakeHoldingsMocks &&
    filteredVsList.length === 0;

  const showMocksBlock =
    !isInitialExposureLoad && showStakeHoldingsMocks && !mockSearchEmpty;

  const pagingSummary =
    !isInitialExposureLoad && filteredVsList.length > 0 ? (
      visibleVsSlice.length < filteredVsList.length ? (
        <p
          className="mb-1 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-pv-muted sm:text-[11px]"
          aria-live="polite"
        >
          {t("holdings.exposurePagingPartial", {
            visible: visibleVsSlice.length,
            total: filteredVsList.length,
          })}
        </p>
      ) : (
        <p
          className="mb-1 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-pv-muted sm:text-[11px]"
          aria-live="polite"
        >
          {t("holdings.exposurePagingAll", { total: filteredVsList.length })}
        </p>
      )
    ) : null;

  return (
    <section
      id="dashboard-exposure"
      className="min-w-0 scroll-mt-[calc(3.5rem+env(safe-area-inset-top,0px)+12px)] lg:col-span-7 xl:col-span-8"
      aria-label={t("holdings.sectionAria")}
    >
      {!isInitialExposureLoad && exposureSummary.filteredTotal > 0 ? (
        <FilteredExposureSummaryStrip summary={exposureSummary} />
      ) : null}
      {headerExtra ? (
        <div className="sticky top-[calc(3.5rem+env(safe-area-inset-top,0px))] z-40 mb-4 bg-pv-bg/92 py-2 backdrop-blur-md supports-[backdrop-filter]:bg-pv-bg/78">
          {headerExtra}
        </div>
      ) : null}
      {pagingSummary}
      <div
        className={`flex flex-col gap-3 sm:gap-4 ${
          exposureRefreshing && totalDuelsCount > 0
            ? "opacity-60 transition-opacity duration-200"
            : ""
        }`}
        aria-busy={exposureRefreshing && totalDuelsCount > 0}
      >
        {/* Loading state: skeleton rows */}
        {isInitialExposureLoad ? (
          <div
            className="flex flex-col gap-3 sm:gap-4"
            role="status"
            aria-label={t("holdings.listLoadingAria")}
          >
            <span className="sr-only">{t("holdings.listLoadingAria")}</span>
            <ExposureListSkeleton count={DASHBOARD_EXPOSURE_PAGE_SIZE} />
          </div>
        ) : null}

        {/* Empty state: search matched nothing in mocks only */}
        {!isInitialExposureLoad && mockOnlySearchEmpty ? (
          <p
            className={`${DASHBOARD_SURFACE_DASHED} px-4 py-6 text-center font-mono text-xs text-pv-muted sm:text-sm`}
            role="status"
          >
            {t("holdings.searchEmpty")}
          </p>
        ) : null}

        {/* Empty state: filters exclude all VS rows but duels exist */}
        {!isInitialExposureLoad && noVsMatchFilters ? (
          <div
            className={`${DASHBOARD_SURFACE_DASHED} px-4 py-6 text-center sm:px-6`}
            role="status"
          >
            <p className="font-mono text-xs text-pv-muted sm:text-sm">
              {t("filterNoResultsDesc")}
            </p>
            <button
              type="button"
              onClick={onResetFilters}
              className="focus-ring mt-4 inline-flex min-h-[44px] items-center justify-center rounded-lg border border-pv-ink/[0.1] bg-pv-ink/[0.04] px-4 py-2 font-display text-[10px] font-bold uppercase tracking-[0.16em] text-pv-text transition-colors hover:border-pv-emerald/35 hover:bg-pv-emerald/[0.08] hover:text-pv-emerald"
            >
              {t("resetFiltersAction")}
            </button>
          </div>
        ) : null}

        {/* Empty state: no duels at all */}
        {!isInitialExposureLoad && noDuelsAtAll ? (
          <div
            className={`${DASHBOARD_SURFACE_DASHED} px-4 py-6 text-center sm:px-6`}
            role="status"
          >
            <p className="font-mono text-xs text-pv-muted sm:text-sm">
              {t("noVSDesc")}
            </p>
            <div className="mt-5 flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-center">
              <Link
                href="/vs/create"
                className="focus-ring inline-flex min-h-[44px] items-center justify-center rounded-lg border border-pv-emerald/50 bg-pv-emerald px-5 py-2.5 font-display text-[10px] font-bold uppercase tracking-[0.16em] text-pv-bg transition-colors hover:border-pv-emerald hover:bg-pv-emerald/90 sm:text-[11px]"
              >
                {t("holdings.emptyCtaCreate")}
              </Link>
              <Link
                href="/explorer"
                className="focus-ring inline-flex min-h-[44px] items-center justify-center rounded-lg border border-pv-ink/[0.1] bg-pv-ink/[0.04] px-5 py-2.5 font-display text-[10px] font-bold uppercase tracking-[0.16em] text-pv-text transition-colors hover:border-pv-emerald/35 hover:bg-pv-emerald/[0.08] hover:text-pv-emerald sm:text-[11px]"
              >
                {t("holdings.emptyCtaExplore")}
              </Link>
            </div>
          </div>
        ) : null}

        {/* Populated state: VS rows */}
        {!isInitialExposureLoad
          ? visibleVsSlice.map((vs) => {
              const rowKey = `vs:${vs.id}` as const;
              return (
                <StakeHoldingVSRow
                  key={vs.id}
                  vs={vs}
                  isOpen={openKey === rowKey}
                  onToggle={() =>
                    setOpenKey(openKey === rowKey ? null : rowKey)
                  }
                  viewerAddress={viewerAddress}
                />
              );
            })
          : null}

        {/* Load more */}
        {!isInitialExposureLoad && hasMoreVs ? (
          <button
            type="button"
            onClick={handleLoadMore}
            className={`focus-ring mx-auto mt-1 flex min-h-[44px] w-full max-w-md items-center justify-center ${DASHBOARD_SURFACE_MUTED} px-4 py-2.5 font-display text-[10px] font-bold uppercase tracking-[0.18em] text-pv-muted transition-colors hover:border-pv-emerald/30 hover:bg-pv-emerald/[0.08] hover:text-pv-emerald sm:text-[11px]`}
          >
            {t("holdings.loadMore")}
          </button>
        ) : null}

        {/* Search empty below VS rows (mocks present but search hidden) */}
        {!isInitialExposureLoad && mockSearchEmpty && !mockOnlySearchEmpty ? (
          <p
            className={`${DASHBOARD_SURFACE_DASHED} px-4 py-6 text-center font-mono text-xs text-pv-muted sm:text-sm`}
            role="status"
          >
            {t("holdings.searchEmpty")}
          </p>
        ) : null}

        {/* Demo mock rows */}
        {showMocksBlock
          ? visibleHoldingIds.map((id) => (
              <StakeHoldingRow
                key={id}
                id={id}
                isOpen={openKey === `mock:${id}`}
                onToggle={() =>
                  setOpenKey(openKey === `mock:${id}` ? null : `mock:${id}`)
                }
              />
            ))
          : null}
      </div>
    </section>
  );
}
