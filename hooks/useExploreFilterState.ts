"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  DEFAULT_EXPLORE_FILTERS,
  parseExploreSearchParams,
  serializeExploreFilters,
  type ExploreFilterState,
} from "@/lib/exploreFilters";

/**
 * Client-side Explore filter state with URL sync (no `router.replace`).
 *
 * `router.replace` with query params in App Router triggers a soft navigation,
 * re-fetches RSC, and feels like a page reload. Here we only update the
 * address bar with `history.replaceState` and let React re-render the lists.
 *
 * Synchronization:
 * - Navigation via `<Link>` or another Next route: `useSearchParams`
 *   changes → state aligns.
 * - Browser back/forward: `popstate` → reads `window.location.search`.
 * - Programmatic updates (updateFilters / resetFilters): a `useEffect`
 *   keyed on the serialized filters writes the URL exactly once per
 *   change, keeping the state updaters pure.
 */
export function useExploreFilterState() {
  const searchParams = useSearchParams();
  const querySignature = searchParams.toString();

  const [filters, setFilters] = useState<ExploreFilterState>(() =>
    parseExploreSearchParams(searchParams)
  );

  // When Next updates the URL (Link, initial navigation, etc.), align state.
  // After a local `history.replaceState`, `querySignature` usually does NOT
  // change, so we don't clobber state.
  useEffect(() => {
    setFilters(
      parseExploreSearchParams(new URLSearchParams(querySignature))
    );
  }, [querySignature]);

  // Sync filter state → URL. Compares serialized filters against the current
  // search string so URL-originated changes (popstate, searchParams) skip the
  // redundant write.
  const serializedFilters = useMemo(
    () => serializeExploreFilters(filters),
    [filters]
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const search = serializedFilters ? `?${serializedFilters}` : "";
    if (search === window.location.search) return;
    const url = `${window.location.pathname}${search}`;
    window.history.replaceState(window.history.state, "", url);
  }, [serializedFilters]);

  const updateFilters = useCallback(
    (patch: Partial<ExploreFilterState>) => {
      setFilters((prev) => ({ ...prev, ...patch }));
    },
    []
  );

  const resetFilters = useCallback(() => {
    setFilters(DEFAULT_EXPLORE_FILTERS);
  }, []);

  // Restore filters from URL on browser back/forward.
  useEffect(() => {
    const onPopState = () => {
      setFilters(
        parseExploreSearchParams(new URLSearchParams(window.location.search))
      );
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  return { filters, updateFilters, resetFilters };
}
