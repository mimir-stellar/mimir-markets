/**
 * Focused automated coverage for `hooks/useExploreFilterState.ts` (#1175).
 *
 * Exercises `useExploreFilterStateCore` under a StrictMode-faithful React hook
 * harness that double-invokes every state updater function before committing
 * effects, proving:
 *   1. `updateFilters` keeps its state updater pure (0 `replaceState` calls
 *      inside the updater even under StrictMode double-invocation) and writes
 *      the URL exactly once after commit.
 *   2. Batched `updateFilters` calls coalesce into a single URL write, and
 *      no-op updates do not write the URL.
 *   3. `resetFilters` restores defaults and strips the query string with a
 *      single `replaceState` call.
 *   4. `popstate` (browser back/forward) restores filters from
 *      `window.location.search` without calling `replaceState`, and cleanup
 *      unregisters the listener on unmount.
 *   5. External `querySignature` changes (Next.js `<Link>` navigation) align
 *      filters without issuing a redundant `replaceState`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import React from "react";

import {
  buildExploreFilterUrl,
  commitExploreFiltersToUrl,
  useExploreFilterStateCore,
  type ExploreHistoryWindow,
} from "../../hooks/useExploreFilterState";
import { DEFAULT_EXPLORE_FILTERS } from "../../lib/exploreFilters";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

// ---------------------------------------------------------------------------
// Fake browser window with popstate dispatch & replaceState audit log
// ---------------------------------------------------------------------------

interface FakeWindow extends ExploreHistoryWindow {
  replaceCalls: Array<{ state: unknown; url: string }>;
  dispatchPopState: (nextSearch: string) => void;
  listenerCount: () => number;
}

function createFakeWindow(pathname = "/en/explorer", initialSearch = ""): FakeWindow {
  const listeners = new Set<() => void>();
  const replaceCalls: Array<{ state: unknown; url: string }> = [];

  const win: FakeWindow = {
    location: { pathname, search: initialSearch },
    history: {
      state: { idx: 1 },
      replaceState(data: unknown, _unused: string, url?: string | URL | null) {
        const str = String(url ?? "");
        replaceCalls.push({ state: data, url: str });
        const qIdx = str.indexOf("?");
        win.location.pathname = qIdx === -1 ? str : str.slice(0, qIdx);
        win.location.search = qIdx === -1 ? "" : str.slice(qIdx);
      },
    },
    addEventListener(type, listener) {
      if (type === "popstate") listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "popstate") listeners.delete(listener);
    },
    replaceCalls,
    dispatchPopState(nextSearch: string) {
      win.location.search = nextSearch;
      for (const listener of [...listeners]) {
        listener();
      }
    },
    listenerCount() {
      return listeners.size;
    },
  };

  return win;
}

// ---------------------------------------------------------------------------
// Minimal React 18 StrictMode hook harness (invokes state updaters TWICE)
// ---------------------------------------------------------------------------

type Deps = ReadonlyArray<unknown> | undefined;

function depsChanged(prev: Deps, next: Deps): boolean {
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function mountHookStrict<T>(renderFn: () => T) {
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  const callbacks: Array<{ fn: unknown; deps: Deps }> = [];
  const effects: Array<{ create: () => void | (() => void); deps: Deps; cleanup?: (() => void) | void }> = [];
  let pendingActions: Array<() => void> = [];
  let updaterInvocations = 0;

  let stateIdx = 0;
  let refIdx = 0;
  let cbIdx = 0;
  let effIdx = 0;
  let currentResult!: T;

  const dispatcher = {
    useState<S>(initial: S | (() => S)): [S, (action: S | ((prev: S) => S)) => void] {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? (initial as () => S)() : initial;
      }
      const setState = (action: S | ((prev: S) => S)) => {
        pendingActions.push(() => {
          const prev = states[idx] as S;
          if (typeof action === "function") {
            const updater = action as (p: S) => S;
            // StrictMode double-invokes state updaters to expose impure side effects.
            updaterInvocations += 1;
            updater(prev);
            updaterInvocations += 1;
            states[idx] = updater(prev);
          } else {
            states[idx] = action;
          }
        });
      };
      return [states[idx] as S, setState];
    },
    useRef<V>(initial: V) {
      const idx = refIdx++;
      if (!(idx in refs)) {
        refs[idx] = { current: initial };
      }
      return refs[idx] as { current: V };
    },
    useCallback<F>(fn: F, deps: Deps): F {
      const idx = cbIdx++;
      const existing = callbacks[idx];
      if (!existing || depsChanged(existing.deps, deps)) {
        callbacks[idx] = { fn, deps };
      }
      return callbacks[idx].fn as F;
    },
    useEffect(create: () => void | (() => void), deps?: Deps) {
      const idx = effIdx++;
      const prev = effects[idx];
      if (!prev) {
        effects[idx] = { create, deps };
      } else if (depsChanged(prev.deps, deps)) {
        effects[idx] = { create, deps, cleanup: prev.cleanup };
      } else {
        // Keep previous effect unchanged; mark as not needing re-run via sentinel
        (effects[idx] as { skip?: boolean }).skip = true;
      }
    },
  };

  const internals = (React as unknown as {
    __SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED: {
      ReactCurrentDispatcher: { current: unknown };
    };
  }).__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;

  function renderOnce() {
    stateIdx = 0;
    refIdx = 0;
    cbIdx = 0;
    effIdx = 0;
    const prevDispatcher = internals.ReactCurrentDispatcher.current;
    internals.ReactCurrentDispatcher.current = dispatcher;
    try {
      currentResult = renderFn();
    } finally {
      internals.ReactCurrentDispatcher.current = prevDispatcher;
    }

    // Flush effects that mounted or whose deps changed
    for (let i = 0; i < effects.length; i++) {
      const eff = effects[i] as {
        create: () => void | (() => void);
        deps: Deps;
        cleanup?: (() => void) | void;
        skip?: boolean;
      };
      if (eff.skip) {
        delete eff.skip;
        continue;
      }
      if (typeof eff.cleanup === "function") {
        eff.cleanup();
      }
      eff.cleanup = eff.create();
    }
  }

  function flush() {
    let guard = 0;
    while (pendingActions.length > 0) {
      guard += 1;
      assert.ok(guard < 20, "render loop detected");
      const batch = pendingActions;
      pendingActions = [];
      for (const act of batch) act();
      renderOnce();
    }
  }

  function act(fn: () => void) {
    fn();
    flush();
  }

  function rerender() {
    renderOnce();
    flush();
  }

  function unmount() {
    for (const eff of effects) {
      if (typeof eff.cleanup === "function") {
        eff.cleanup();
      }
    }
  }

  renderOnce();
  flush();

  return {
    get current() {
      return currentResult;
    },
    get updaterInvocations() {
      return updaterInvocations;
    },
    act,
    rerender,
    unmount,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("updateFilters: writes URL once after commit even when React StrictMode runs updater twice", () => {
  const win = createFakeWindow("/en/explorer", "");
  const hook = mountHookStrict(() => useExploreFilterStateCore("", win));

  // Initial mount must not call replaceState
  assert.equal(win.replaceCalls.length, 0);
  assert.deepEqual(hook.current.filters, DEFAULT_EXPLORE_FILTERS);

  // Single update under StrictMode double-invoked state updater
  hook.act(() => {
    hook.current.updateFilters({ cat: "sports", sort: "expiring" });
  });

  assert.equal(hook.updaterInvocations, 2, "StrictMode harness ran state updater twice");
  assert.equal(win.replaceCalls.length, 1, "URL must be written exactly once per committed change");
  assert.equal(win.replaceCalls[0].url, "/en/explorer?cat=sports&sort=expiring");
  assert.equal(hook.current.filters.cat, "sports");
  assert.equal(hook.current.filters.sort, "expiring");

  // Batched updates in one tick coalesce into a single replaceState
  hook.act(() => {
    hook.current.updateFilters({ minStake: 5 });
    hook.current.updateFilters({ search: "btc" });
  });

  assert.equal(win.replaceCalls.length, 2, "batched filter patches should commit one URL write");
  assert.equal(win.replaceCalls[1].url, "/en/explorer?cat=sports&min=5&sort=expiring&q=btc");

  // No-op update (same serialized query) produces zero extra replaceState writes
  hook.act(() => {
    hook.current.updateFilters({ cat: "sports" });
  });
  assert.equal(win.replaceCalls.length, 2);

  hook.unmount();
});

test("resetFilters: restores defaults and strips query string in one replaceState call", () => {
  const win = createFakeWindow("/en/explorer", "?cat=crypto&sort=highest");
  const hook = mountHookStrict(() =>
    useExploreFilterStateCore("cat=crypto&sort=highest", win),
  );

  assert.equal(hook.current.filters.cat, "crypto");
  assert.equal(hook.current.filters.sort, "highest");
  assert.equal(win.replaceCalls.length, 0);

  hook.act(() => {
    hook.current.resetFilters();
  });

  assert.deepEqual(hook.current.filters, DEFAULT_EXPLORE_FILTERS);
  assert.equal(win.replaceCalls.length, 1);
  assert.equal(win.replaceCalls[0].url, "/en/explorer");
  assert.equal(win.location.search, "");

  // Calling resetFilters again when already at defaults writes nothing
  hook.act(() => {
    hook.current.resetFilters();
  });
  assert.equal(win.replaceCalls.length, 1);

  hook.unmount();
});

test("popstate: browser back/forward restores filters without calling replaceState and cleans up on unmount", () => {
  const win = createFakeWindow("/en/explorer", "");
  const hook = mountHookStrict(() => useExploreFilterStateCore("", win));

  assert.equal(win.listenerCount(), 1);

  // User applies a filter -> 1 replaceState
  hook.act(() => {
    hook.current.updateFilters({ cat: "weather", underdogOnly: true });
  });
  assert.equal(win.replaceCalls.length, 1);
  assert.equal(win.location.search, "?cat=weather&underdog=1");

  // Browser Back fires popstate with a previous URL -> filters restored, NO replaceState
  hook.act(() => {
    win.dispatchPopState("?cat=sports&min=10&view=closed");
  });
  assert.equal(hook.current.filters.cat, "sports");
  assert.equal(hook.current.filters.minStake, 10);
  assert.equal(hook.current.filters.view, "closed");
  assert.equal(hook.current.filters.underdogOnly, false);
  assert.equal(win.replaceCalls.length, 1, "popstate must not overwrite history via replaceState");

  // Browser Back to bare URL restores defaults without calling replaceState
  hook.act(() => {
    win.dispatchPopState("");
  });
  assert.deepEqual(hook.current.filters, DEFAULT_EXPLORE_FILTERS);
  assert.equal(win.replaceCalls.length, 1);

  hook.unmount();
  assert.equal(win.listenerCount(), 0, "unmount must remove popstate listener");
});

test("external querySignature change aligns filters without redundant replaceState", () => {
  const win = createFakeWindow("/en/explorer", "");
  let sig = "";
  const hook = mountHookStrict(() => useExploreFilterStateCore(sig, win));

  sig = "cat=crypto&sort=upside";
  win.location.search = "?cat=crypto&sort=upside";
  hook.rerender();

  assert.equal(hook.current.filters.cat, "crypto");
  assert.equal(hook.current.filters.sort, "upside");
  assert.equal(win.replaceCalls.length, 0);

  hook.unmount();
});

test("URL helpers and English-only comments guard", () => {
  assert.equal(buildExploreFilterUrl("/en/explorer", ""), "/en/explorer");
  assert.equal(buildExploreFilterUrl("/en/explorer", "cat=sports"), "/en/explorer?cat=sports");

  // Explicit null window (SSR) returns false safely
  assert.equal(commitExploreFiltersToUrl("cat=sports", null), false);

  // Source guard: no Spanish comments or replaceState inside setFilters updater
  const source = readFileSync(
    path.join(REPO_ROOT, "hooks/useExploreFilterState.ts"),
    "utf8",
  );
  assert.doesNotMatch(source, /Estado de filtros|Sincronización|Cuando Next|Atrás\/adelante/);
  assert.doesNotMatch(source, /setFilters\(\(prev\)\s*=>\s*\{[^}]*replaceState/s);
});
