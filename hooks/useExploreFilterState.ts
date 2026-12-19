"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  DEFAULT_EXPLORE_FILTERS,
  parseExploreSearchParams,
  serializeExploreFilters,
  type ExploreFilterState,
} from "@/lib/exploreFilters";

/** Minimal window subset required for URL synchronization and popstate listening. */
export interface ExploreHistoryWindow {
  location: { pathname: string; search: string };
  history: {
    state: unknown;
    replaceState: (data: unknown, unused: string, url?: string | URL | null) => void;
  };
  addEventListener: (type: "popstate", listener: () => void) => void;
  removeEventListener: (type: "popstate", listener: () => void) => void;
}

/** Pure state transition helper used by `updateFilters`. */
export function applyExploreFilterPatch(
  prev: ExploreFilterState,
  patch: Partial<ExploreFilterState>,
): ExploreFilterState {
  return { ...prev, ...patch };
}

/** Build the explorer URL for a pathname and serialized query string. */
export function buildExploreFilterUrl(
  pathname: string,
  serializedFilters: string,
): string {
  return serializedFilters ? `${pathname}?${serializedFilters}` : pathname;
}

/**
 * Write the serialized filter query to the browser URL via `history.replaceState`
 * only when the current location search differs. Returns `true` if a write occurred.
 */
export function commitExploreFiltersToUrl(
  serializedFilters: string,
  win?: ExploreHistoryWindow | null,
): boolean {
  const target =
    win === undefined
      ? typeof window !== "undefined"
        ? (window as unknown as ExploreHistoryWindow)
        : null
      : win;
  if (!target) return false;

  const nextSearch = serializedFilters ? `?${serializedFilters}` : "";
  if (target.location.search === nextSearch) return false;

  const nextUrl = buildExploreFilterUrl(target.location.pathname, serializedFilters);
  target.history.replaceState(target.history.state, "", nextUrl);
  return true;
}

/**
 * Core hook implementing client-side Explorer filter state and URL synchronization
 * without `router.replace`.
 *
 * Using `router.replace` with query params in Next.js App Router triggers a soft
 * navigation and RSC re-fetch, making filter tweaks feel like a page reload.
 * Instead, local filter edits update React state via pure updaters and commit the
 * serialized query string via `history.replaceState` inside a post-commit effect
 * so React Strict Mode double-invocations never write the URL twice.
 *
 * External synchronization:
 * - Next.js route / `<Link>` navigation: `querySignature` changes -> align state
 *   without issuing a redundant `replaceState`.
 * - Browser back / forward navigation: `popstate` -> restore filters from
 *   `window.location.search` without overwriting browser history.
 */
export function useExploreFilterStateCore(
  querySignature: string,
  win?: ExploreHistoryWindow | null,
) {
  const [filters, setFilters] = useState<ExploreFilterState>(() =>
    parseExploreSearchParams(new URLSearchParams(querySignature)),
  );

  // Tracks whether the current filter state was produced by a local user action
  // (`updateFilters` / `resetFilters`) and should be committed to the URL after render.
  const pendingUrlCommitRef = useRef(false);
  const lastQuerySignatureRef = useRef(querySignature);

  // When Next.js updates the URL (Link navigation, route change), align local
  // state without triggering a local `history.replaceState`. After a local
  // `history.replaceState`, `querySignature` does not change, so state is preserved.
  useEffect(() => {
    if (querySignature === lastQuerySignatureRef.current) return;
    lastQuerySignatureRef.current = querySignature;
    pendingUrlCommitRef.current = false;
    setFilters(parseExploreSearchParams(new URLSearchParams(querySignature)));
  }, [querySignature]);

  const serializedFilters = serializeExploreFilters(filters);

  // Commit local filter changes to the URL outside the React state updater so
  // each committed filter change writes the URL at most once.
  useEffect(() => {
    if (!pendingUrlCommitRef.current) return;
    pendingUrlCommitRef.current = false;
    commitExploreFiltersToUrl(serializedFilters, win);
  }, [serializedFilters, win]);

  const updateFilters = useCallback((patch: Partial<ExploreFilterState>) => {
    pendingUrlCommitRef.current = true;
    setFilters((prev) => applyExploreFilterPatch(prev, patch));
  }, []);

  const resetFilters = useCallback(() => {
    pendingUrlCommitRef.current = true;
    setFilters(DEFAULT_EXPLORE_FILTERS);
  }, []);

  // Restore filter state on browser back/forward navigation without rewriting history.
  useEffect(() => {
    const target =
      win === undefined
        ? typeof window !== "undefined"
          ? (window as unknown as ExploreHistoryWindow)
          : null
        : win;
    if (!target) return;

    const onPopState = () => {
      pendingUrlCommitRef.current = false;
      setFilters(
        parseExploreSearchParams(new URLSearchParams(target.location.search)),
      );
    };
    target.addEventListener("popstate", onPopState);
    return () => target.removeEventListener("popstate", onPopState);
  }, [win]);

  return { filters, updateFilters, resetFilters };
}

/**
 * Client-side Explorer filter state backed by URL query parameters.
 */
export function useExploreFilterState() {
  const searchParams = useSearchParams();
  return useExploreFilterStateCore(searchParams.toString());
}
