"use client";

import { useState, type ReactNode } from "react";
import { type VSData } from "@/lib/contract";
import { StakeHoldingsColumn, type StakeHoldingOpenKey } from "./StakeHoldingsColumn";
import { RiskAndActionsColumn } from "./RiskAndActionsColumn";

// Re-export so callers that import StakeHoldingOpenKey from this module
// continue to work without updating their own import paths.
export type { StakeHoldingOpenKey };

export default function DashboardPortfolioSection({
  stakeHoldingsHeaderExtra,
  stakeHoldingsSearchQuery = "",
  filteredVsList,
  showStakeHoldingsMocks,
  exposureFilterKey,
  onResetFilters,
  totalDuelsCount,
  wins = 0,
  losses = 0,
  exposureLoading = false,
  exposureRefreshing = false,
  viewerAddress,
  onLoadMoreExposure,
}: {
  stakeHoldingsHeaderExtra?: ReactNode;
  /** Misma cadena que el input de búsqueda del filtro VS (filtra filas de tenencias mock). */
  stakeHoldingsSearchQuery?: string;
  /** Lista de VS del usuario tras tabs + filtros Explore (fuente única Active Exposure). */
  filteredVsList: VSData[];
  showStakeHoldingsMocks: boolean;
  /** Cambia cuando cambian filtros; resetea el paginado "Load more". */
  exposureFilterKey: string;
  onResetFilters: () => void;
  totalDuelsCount: number;
  wins?: number;
  losses?: number;
  exposureLoading?: boolean;
  exposureRefreshing?: boolean;
  viewerAddress?: string | null;
  /** Notifica al padre la nueva página solicitada (para telemetría/rollout). */
  onLoadMoreExposure?: (nextCount: number) => void;
}) {
  const [openKey, setOpenKey] = useState<StakeHoldingOpenKey | null>(null);

  return (
    <div className="mb-10 grid grid-cols-1 gap-8 lg:grid-cols-12 lg:gap-10 xl:gap-12">
      <StakeHoldingsColumn
        openKey={openKey}
        setOpenKey={setOpenKey}
        headerExtra={stakeHoldingsHeaderExtra}
        stakeHoldingsSearchQuery={stakeHoldingsSearchQuery}
        filteredVsList={filteredVsList}
        showStakeHoldingsMocks={showStakeHoldingsMocks}
        exposureFilterKey={exposureFilterKey}
        onResetFilters={onResetFilters}
        totalDuelsCount={totalDuelsCount}
        exposureLoading={exposureLoading}
        exposureRefreshing={exposureRefreshing}
        viewerAddress={viewerAddress}
        onLoadMoreExposure={onLoadMoreExposure}
      />
      <RiskAndActionsColumn
        wins={wins}
        losses={losses}
        asideRefreshing={exposureRefreshing && totalDuelsCount > 0}
      />
    </div>
  );
}
