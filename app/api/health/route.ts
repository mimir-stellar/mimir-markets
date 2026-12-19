/**
 * Operational health probe.
 *
 * Public but deliberately thin: severities, thresholds and the measurements
 * behind them, and nothing about users, markets or addresses. A status page
 * nobody can reach during an incident is not a status page, so this stays
 * unauthenticated — which is also why it must never leak anything an attacker
 * could use.
 *
 * Returns 503 only when something is actually broken. A warning stays 200,
 * because a load balancer that pulls the app out of rotation over a slow research
 * source turns a degradation into an outage. A dependency probe that misses the
 * overall deadline follows the same rule: the response still arrives within the
 * bound, and the probe is reported as degraded (a warn alarm naming the group)
 * rather than as healthy or as missing.
 */

import { NextResponse } from "next/server";

import { getSettlementBacklog, getSyncMeta, isDbConfigured } from "@/lib/db";
import {
  evaluateHealth,
  healthHttpStatus,
  healthProbeDeadlineMs,
  isProbeTimedOut,
  probeWithDeadline,
  type FailureWindow,
  type HealthProbeGroup,
  type HealthProbeTimers,
  type HealthSnapshot,
  type WorkerBeat,
} from "@/lib/ops/health";
import {
  readFailureWindow,
  readWorkerBeats,
  type TrackedDependency,
} from "@/lib/ops/heartbeat";
import { readAgentBalances } from "@/lib/agent-wallets";
import { isAccountAddress } from "@/lib/stellar";

export const dynamic = "force-dynamic";

const EMPTY_WINDOW: FailureWindow = { attempts: 0, failures: 0 };

/**
 * The dependency probes `/api/health` runs, injectable so the route's deadline
 * behavior is testable without a database, a Horizon client or a clock.
 */
export interface HealthRouteProbes {
  isDbConfigured(): boolean;
  readWorkerBeats(): Promise<WorkerBeat[]>;
  getSyncMeta(key: string): Promise<string | null>;
  getSettlementBacklog(): Promise<{ count: number; oldestOverdueSec: number } | null>;
  readFailureWindow(dependency: TrackedDependency, nowMs: number): Promise<FailureWindow>;
  readAgentBalances(address: string): Promise<{ usdc: number | null }>;
}

function defaultHealthProbes(): HealthRouteProbes {
  return {
    isDbConfigured: () => isDbConfigured(),
    readWorkerBeats: () => readWorkerBeats(),
    getSyncMeta: (key) => getSyncMeta(key),
    getSettlementBacklog: () => getSettlementBacklog(),
    readFailureWindow: (dependency, nowMs) => readFailureWindow(dependency, nowMs),
    readAgentBalances: (address) => readAgentBalances(address),
  };
}

export interface HealthRouteOptions {
  /** Dependency probes; defaults wire the production readers. */
  probes?: HealthRouteProbes;
  /** Environment to read role keys and the deadline override from. */
  env?: Record<string, string | undefined>;
  /** Clock override, so deadline behavior is deterministic under test. */
  nowMs?: number;
  /** Overall probe deadline override; defaults to HEALTH_PROBE_DEADLINE_MS. */
  deadlineMs?: number;
  /** Timer injection, so tests can exercise the deadline without sleeping. */
  timers?: HealthProbeTimers;
}

export async function GET(_request?: Request, opts: HealthRouteOptions = {}): Promise<Response> {
  const probes = opts.probes ?? defaultHealthProbes();
  const env = opts.env ?? process.env;
  const nowMs = opts.nowMs ?? Date.now();
  const deadlineMs = opts.deadlineMs ?? healthProbeDeadlineMs(env);
  const timers = opts.timers ?? {};

  if (!probes.isDbConfigured()) {
    // Without a database there are no signals at all, and pretending otherwise
    // would report a green probe for a system that cannot serve a single market.
    return NextResponse.json(
      {
        status: "critical",
        alarms: [{ id: "db.unconfigured", severity: "critical", message: "DATABASE_URL is not configured" }],
        operationalStatusUrl: "/api/health/status",
      },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }

  const agentRoles = [
    { name: "oracle", pub: env.ORACLE_PUBLIC ?? env.STELLAR_ORACLE_PUBLIC },
    { name: "market_creator", pub: env.CREATOR_PUBLIC ?? env.STELLAR_CREATOR_PUBLIC },
  ];

  // Three probe groups run in parallel, and each group is bounded by the same
  // overall deadline, so the response cannot be stalled by any single hung
  // dependency read inside them.
  const [db, windows, balances] = await Promise.all([
    probeWithDeadline(
      Promise.all([
        probes.readWorkerBeats().catch(() => [] as WorkerBeat[]),
        probes.getSyncMeta("last_sync_at").catch(() => null),
        probes.getSettlementBacklog().catch(() => null),
      ]),
      deadlineMs,
      timers,
    ),
    probeWithDeadline(
      Promise.all([
        probes.readFailureWindow("rpc", nowMs).catch(() => EMPTY_WINDOW),
        probes.readFailureWindow("facilitator", nowMs).catch(() => EMPTY_WINDOW),
        probes.readFailureWindow("sources", nowMs).catch(() => EMPTY_WINDOW),
      ]),
      deadlineMs,
      timers,
    ),
    probeWithDeadline(
      Promise.all(
        agentRoles.map(async (role) => {
          if (!role.pub || !isAccountAddress(role.pub)) return { name: role.name, balance: null };
          try {
            const bal = await probes.readAgentBalances(role.pub);
            return { name: role.name, balance: bal.usdc };
          } catch {
            return { name: role.name, balance: null };
          }
        }),
      ),
      deadlineMs,
      timers,
    ),
  ]);

  const dbTimedOut = isProbeTimedOut(db);
  const windowsTimedOut = isProbeTimedOut(windows);
  const balancesTimedOut = isProbeTimedOut(balances);

  const timedOutProbes: HealthProbeGroup[] = [];
  if (dbTimedOut) timedOutProbes.push("database");
  if (windowsTimedOut) timedOutProbes.push("failure-window");
  if (balancesTimedOut) timedOutProbes.push("balance");

  // A timed-out group has no signals, so its snapshot fields are neutral
  // placeholders that the evaluator suppresses in favor of the degraded alarm.
  const workers = dbTimedOut ? [] : db[0];
  const lastSyncAt = dbTimedOut ? null : db[1];
  const backlog = dbTimedOut ? null : db[2];
  const rpc = windowsTimedOut ? EMPTY_WINDOW : windows[0];
  const facilitator = windowsTimedOut ? EMPTY_WINDOW : windows[1];
  const sources = windowsTimedOut ? EMPTY_WINDOW : windows[2];
  const agentBalancesList = balancesTimedOut ? [] : balances;

  const lastSyncMs = Number(lastSyncAt ?? "0");
  const snapshot: HealthSnapshot = {
    workers,
    indexLastSyncAgeSec:
      Number.isFinite(lastSyncMs) && lastSyncMs > 0
        ? Math.max(0, Math.round((nowMs - lastSyncMs) / 1000))
        : null,
    // Job queueing is the workers' own poll interval today, so there is no
    // separate queue to lag. Reported as zero rather than invented.
    oldestQueuedJobAgeSec: 0,
    oldestOverdueSettlementSec: backlog?.oldestOverdueSec ?? 0,
    oracleBacklog: backlog?.count ?? 0,
    rpc,
    facilitator,
    sources: sources ?? EMPTY_WINDOW,
    ...(balancesTimedOut ? {} : { agentBalancesUsdc: Object.fromEntries(agentBalancesList.map((a) => [a.name, a.balance])) }),
    ...(timedOutProbes.length > 0 ? { timedOutProbes } : {}),
  };

  const report = evaluateHealth(snapshot, nowMs);

  // A failed backlog query means the claims table is unreadable, which the
  // snapshot above would otherwise report as an empty, healthy backlog. A
  // deadline miss is not that: it is reported as a degraded probe alarm instead.
  if (!dbTimedOut && backlog === null) {
    report.alarms.unshift({
      id: "db.claims_unreadable",
      severity: "critical",
      message: "settlement backlog query failed",
      observed: 0,
      threshold: 0,
      unit: "count",
    });
    report.status = "critical";
  }

  return NextResponse.json(
    {
      ...report,
      operationalStatusUrl: "/api/health/status",
    },
    {
      status: healthHttpStatus(report.status),
      headers: { "Cache-Control": "no-store" },
    },
  );
}
