"use client";

import { useMemo } from "react";
import { motion } from "framer-motion";
import { useTranslations } from "next-intl";
import { Link } from "@/i18n/navigation";
import { CirclePlus, Compass } from "lucide-react";
import {
  DASHBOARD_PANEL_SURFACE,
  DASHBOARD_SURFACE_DASHED,
} from "@/lib/dashboardSurface";
import { toRiskProfilePct } from "@/lib/dashboardRiskProfile";

// Re-export so callers can reach the pure function without importing the
// component file (useful for tests that cannot render JSX).
export { toRiskProfilePct };

// ── Shared easing ─────────────────────────────────────────────────────────────
const ease = [0.25, 0.1, 0.25, 1] as const;

// ── Risk allocation profile card ──────────────────────────────────────────────

function RiskAllocationProfileCard({
  wins,
  losses,
  className = "",
}: {
  wins: number;
  losses: number;
  className?: string;
}) {
  const t = useTranslations("dashboard");
  const riskProfile = useMemo(
    () => toRiskProfilePct(wins, losses),
    [wins, losses],
  );

  return (
    <section
      className={`${DASHBOARD_PANEL_SURFACE} ${className}`}
      aria-label={t("holdings.riskSectionAria")}
    >
      <h2 className="mb-5 font-display text-xs font-bold uppercase tracking-[0.18em] text-pv-text sm:text-[11px] sm:tracking-[0.2em]">
        {t("holdings.riskTitle")}
      </h2>
      <div className="space-y-5">
        {riskProfile.map((row) => (
          <div key={row.key}>
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-display text-[10px] font-bold uppercase tracking-[0.14em] text-pv-muted">
                {t(`holdings.risk.${row.key}` as never)}
              </span>
              <span className="font-mono text-[11px] font-bold tabular-nums text-pv-text">
                {row.pct}%
              </span>
            </div>
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-pv-ink/[0.08]"
              role="progressbar"
              aria-valuenow={row.pct}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <motion.div
                className="h-full rounded-full bg-pv-emerald"
                initial={{ width: 0 }}
                animate={{ width: `${row.pct}%` }}
                transition={{ duration: 0.65, ease, delay: 0.05 }}
              />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

// ── RiskAndActionsColumn (exported) ───────────────────────────────────────────

export interface RiskAndActionsColumnProps {
  wins: number;
  losses: number;
  asideRefreshing: boolean;
}

export function RiskAndActionsColumn({
  wins,
  losses,
  asideRefreshing,
}: RiskAndActionsColumnProps) {
  const t = useTranslations("dashboard");

  return (
    <aside
      className={`flex min-w-0 flex-col gap-4 lg:col-span-5 xl:col-span-4 ${
        asideRefreshing ? "opacity-60 transition-opacity duration-200" : ""
      }`}
      aria-busy={asideRefreshing}
    >
      {/* Risk profile — hidden on mobile, visible on desktop */}
      <RiskAllocationProfileCard
        wins={wins}
        losses={losses}
        className="hidden lg:block"
      />

      {/* Quick actions */}
      <section
        className={DASHBOARD_PANEL_SURFACE}
        aria-label={t("holdings.quickActionsAria")}
      >
        <h2 className="mb-4 font-display text-xs font-bold uppercase tracking-[0.18em] text-pv-muted sm:mb-5 sm:text-sm sm:tracking-[0.2em]">
          {t("holdings.quickActionsTitle")}
        </h2>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-3">
          <Link
            href="/vs/create"
            className="group flex min-h-[3.75rem] items-center justify-center gap-3 rounded-lg border border-pv-emerald/45 bg-pv-emerald/[0.08] px-4 py-3.5 text-center font-display text-xs font-bold uppercase leading-snug tracking-wide text-pv-emerald transition-[color,border-color,background-color] duration-300 hover:border-pv-emerald/65 hover:bg-pv-emerald/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pv-emerald/40 focus-visible:ring-offset-2 focus-visible:ring-offset-pv-bg sm:min-h-[4rem] sm:px-5 sm:text-sm"
          >
            <CirclePlus
              size={22}
              strokeWidth={2}
              className="shrink-0 text-pv-emerald transition-colors duration-300 group-hover:text-pv-emerald"
              aria-hidden
            />
            <span>{t("holdings.actionCreate")}</span>
          </Link>
          <Link
            href="/explorer"
            className="group flex min-h-[3.75rem] items-center justify-center gap-3 rounded-lg border border-pv-ink/[0.1] bg-transparent px-4 py-3.5 text-center font-display text-xs font-bold uppercase leading-snug tracking-wide text-pv-muted transition-[color,border-color,background-color] duration-300 hover:border-pv-ink/[0.2] hover:bg-pv-ink/[0.04] hover:text-pv-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pv-emerald/40 focus-visible:ring-offset-2 focus-visible:ring-offset-pv-bg sm:min-h-[4rem] sm:px-5 sm:text-sm"
          >
            <Compass
              size={22}
              strokeWidth={2}
              className="shrink-0 text-pv-muted transition-colors duration-300 group-hover:text-pv-text"
              aria-hidden
            />
            <span>{t("holdings.actionAnalysis")}</span>
          </Link>
          <button
            type="button"
            className={`flex min-h-[3.75rem] w-full cursor-not-allowed items-center justify-center gap-3 ${DASHBOARD_SURFACE_DASHED} px-4 py-3.5 text-center font-display text-xs font-bold uppercase leading-snug tracking-wide text-pv-muted opacity-90 sm:col-span-2 sm:min-h-[4rem] sm:px-5 sm:text-sm`}
            disabled
            title={t("holdings.withdrawSoon")}
          >
            <img
              src="/icons/wallet.svg"
              alt=""
              width={22}
              height={22}
              className="h-[22px] w-[22px] shrink-0 object-contain opacity-90 [filter:invert(1)]"
              aria-hidden
            />
            <span>{t("holdings.actionWithdraw")}</span>
          </button>
        </div>
      </section>

      {/* Friends / invite placeholder */}
      <section
        className={`${DASHBOARD_SURFACE_DASHED} px-4 py-8 text-center transition-colors duration-300 hover:border-pv-ink/[0.16] sm:py-9`}
        aria-label={t("holdings.friendsAria")}
      >
        <h2 className="font-display text-xs font-bold uppercase tracking-[0.22em] text-pv-muted">
          {t("holdings.friendsTitle")}
        </h2>
        <p className="mt-2 font-mono text-[10px] text-pv-muted/90 sm:text-[11px]">
          {t("holdings.friendsHint")}
        </p>
      </section>
    </aside>
  );
}
