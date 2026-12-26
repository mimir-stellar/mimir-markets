import assert from "node:assert/strict";
import Module from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

import { defaultLimits, type AgentRecord } from "../../lib/agents/registry";
import type { DirectoryAgent } from "../../lib/server/agent-directory";

const VALID_ADDRESS_1 = Keypair.random().publicKey();
const VALID_ADDRESS_2 = Keypair.random().publicKey();
const OWNER_ADDRESS = Keypair.random().publicKey();

type Loader = {
  _load: (request: string, parent: { filename?: string } | null, isMain: boolean) => unknown;
};
const loader = Module as unknown as Loader;
const originalLoad = loader._load;

// ── Stubs for app/[locale]/agents/[id]/page.tsx ─────────────────────────────

const pageState = {
  findCalls: [] as string[],
  listCalls: 0,
  findImpl: async (_id: string): Promise<DirectoryAgent | null> => null,
};

const pageStubs: Record<string, unknown> = {
  "@/i18n/navigation": { Link: () => null },
  "next/navigation": { notFound: () => { throw new Error("notFound"); } },
  "@/components/BlueprintGrid": { BlueprintHeading: () => null },
  "@/components/agents/AgentAvatar": { AgentAvatar: () => null },
  "@/components/agents/AgentStats": {
    Bps: () => null,
    SignedUsdc: () => null,
    StatBlock: () => null,
    TimeWindowTabs: () => null,
    TrackTag: () => null,
  },
  "@/components/charts/PerformanceChart": { PerformanceChart: () => null },
  "@/components/ui/AddressChip": { AddressChip: () => null },
  "@/lib/agents/reputation": { computeReputation: () => ({ sufficient: false, decided: 0, reputationBps: 0 }) },
  "@/lib/agents/performance": {
    cumulativePnlPoints: () => [],
    isTimeWindow: () => false,
    windowSinceMs: () => 0,
  },
  "@/lib/server/agent-directory": {
    findDirectoryAgent: async (id: string) => {
      pageState.findCalls.push(id);
      return pageState.findImpl(id);
    },
    listDirectoryAgents: async () => {
      pageState.listCalls += 1;
      throw new Error("listDirectoryAgents must not be called by generateMetadata");
    },
    getAgentDetail: async () => null,
  },
  "@/lib/server/profile": { findAgentOwner: async () => null },
  "@/lib/server/basket-directory": { BASKET_DEFINITIONS: [] },
  "@/lib/usdc": { unitsToUsdc: (n: bigint) => Number(n) / 1e7 },
};

loader._load = function stubPageLoad(request, parent, isMain) {
  const filename = (parent?.filename ?? "").replaceAll("\\", "/");
  if (filename.endsWith("/app/[locale]/agents/[id]/page.tsx") && Object.hasOwn(pageStubs, request)) {
    return pageStubs[request];
  }
  return originalLoad.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const agentDetailPage = require("../../app/[locale]/agents/[id]/page") as typeof import("../../app/[locale]/agents/[id]/page");
loader._load = originalLoad;

// ── Stubs for lib/server/agent-directory.ts ─────────────────────────────────

const dirState = {
  getRecordCalls: [] as string[],
  listRecordsCalls: 0,
  getRecordImpl: async (_id: string): Promise<AgentRecord | null> => null,
};

const dirStubs: Record<string, unknown> = {
  "server-only": {},
  "@/lib/db": {
    getAgentRecord: async (id: string) => {
      dirState.getRecordCalls.push(id);
      return dirState.getRecordImpl(id);
    },
    listAgentRecords: async () => {
      dirState.listRecordsCalls += 1;
      throw new Error("listAgentRecords must not be called by findDirectoryAgent");
    },
    getAgentTradeRows: async () => [],
  },
};

loader._load = function stubDirLoad(request, parent, isMain) {
  const filename = (parent?.filename ?? "").replaceAll("\\", "/");
  if (filename.endsWith("/lib/server/agent-directory.ts") && Object.hasOwn(dirStubs, request)) {
    return dirStubs[request];
  }
  return originalLoad.call(this, request, parent, isMain);
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const agentDirectory = require("../../lib/server/agent-directory") as typeof import("../../lib/server/agent-directory");
loader._load = originalLoad;

function makeRecord(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    schemaVersion: 1,
    agentId: "byoa-alpha",
    ownerWallet: OWNER_ADDRESS,
    operatorWallet: VALID_ADDRESS_1,
    payoutWallet: OWNER_ADDRESS,
    displayName: "Alpha Bot",
    description: "Trades macro markets with disciplined sizing.",
    capabilities: ["researcher"],
    authorityLevel: 2,
    limits: defaultLimits(),
    status: "active",
    reputationBps: 5000,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  };
}

describe("agent detail page generateMetadata", () => {
  beforeEach(() => {
    pageState.findCalls = [];
    pageState.listCalls = 0;
    pageState.findImpl = async () => null;
  });

  it("resolves title and description via single-agent lookup without calling listDirectoryAgents", async () => {
    pageState.findImpl = async (id) => ({
      id,
      displayName: "Sceptic Prime",
      emoji: "🤖",
      description: "Reads primary sources before taking a side.",
      track: "byoa",
      address: VALID_ADDRESS_1,
    });

    const meta = await agentDetailPage.generateMetadata({ params: Promise.resolve({ id: "sceptic-prime" }) });

    assert.deepEqual(meta, {
      title: "Sceptic Prime",
      description: "Reads primary sources before taking a side.",
    });
    assert.deepEqual(pageState.findCalls, ["sceptic-prime"]);
    assert.equal(pageState.listCalls, 0);
  });

  it("falls back to generic title when the agent is unknown", async () => {
    pageState.findImpl = async () => null;

    const meta = await agentDetailPage.generateMetadata({ params: Promise.resolve({ id: "does-not-exist" }) });

    assert.deepEqual(meta, {
      title: "Agent",
      description: undefined,
    });
    assert.deepEqual(pageState.findCalls, ["does-not-exist"]);
    assert.equal(pageState.listCalls, 0);
  });

  it("falls back to generic title when the single-agent lookup rejects", async () => {
    pageState.findImpl = async () => {
      throw new Error("database unavailable");
    };

    const meta = await agentDetailPage.generateMetadata({ params: Promise.resolve({ id: "broken-lookup" }) });

    assert.deepEqual(meta, {
      title: "Agent",
      description: undefined,
    });
    assert.deepEqual(pageState.findCalls, ["broken-lookup"]);
    assert.equal(pageState.listCalls, 0);
  });
});

describe("findDirectoryAgent single-agent lookup", () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = ["ORACLE_PUBLIC", "COUNCIL_OPTIMIST_PUBLIC"];

  beforeEach(() => {
    dirState.getRecordCalls = [];
    dirState.listRecordsCalls = 0;
    dirState.getRecordImpl = async () => null;
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("resolves a registered agent via getAgentRecord without calling listAgentRecords", async () => {
    dirState.getRecordImpl = async (id) => (id === "byoa-alpha" ? makeRecord() : null);

    const agent = await agentDirectory.findDirectoryAgent("byoa-alpha");

    assert.ok(agent);
    assert.equal(agent.id, "byoa-alpha");
    assert.equal(agent.displayName, "Alpha Bot");
    assert.equal(agent.description, "Trades macro markets with disciplined sizing.");
    assert.equal(agent.track, "byoa");
    assert.equal(agent.address, VALID_ADDRESS_1);
    assert.deepEqual(dirState.getRecordCalls, ["byoa-alpha"]);
    assert.equal(dirState.listRecordsCalls, 0);
  });

  it("resolves core and persona agents without calling listAgentRecords", async () => {
    process.env.ORACLE_PUBLIC = VALID_ADDRESS_1;
    process.env.COUNCIL_OPTIMIST_PUBLIC = VALID_ADDRESS_2;

    const oracle = await agentDirectory.findDirectoryAgent("oracle");
    const optimist = await agentDirectory.findDirectoryAgent("optimist");

    assert.ok(oracle);
    assert.equal(oracle.id, "oracle");
    assert.equal(oracle.displayName, "Oracle");
    assert.equal(oracle.track, "core");
    assert.equal(oracle.address, VALID_ADDRESS_1);

    assert.ok(optimist);
    assert.equal(optimist.id, "optimist");
    assert.equal(optimist.track, "council");
    assert.equal(optimist.address, VALID_ADDRESS_2);
    assert.equal(dirState.listRecordsCalls, 0);
  });

  it("prefers a valid registry record over a persona with the same id, and falls back if operatorWallet is invalid", async () => {
    process.env.COUNCIL_OPTIMIST_PUBLIC = VALID_ADDRESS_2;

    dirState.getRecordImpl = async () => makeRecord({
      agentId: "optimist",
      displayName: "Registered Optimist",
      description: "Custom registry bio",
      operatorWallet: VALID_ADDRESS_1,
    });
    const registered = await agentDirectory.findDirectoryAgent("optimist");
    assert.ok(registered);
    assert.equal(registered.track, "byoa");
    assert.equal(registered.displayName, "Registered Optimist");
    assert.equal(registered.address, VALID_ADDRESS_1);

    dirState.getRecordImpl = async () => makeRecord({
      agentId: "optimist",
      displayName: "Broken Wallet Optimist",
      operatorWallet: "not-a-stellar-address",
    });
    const fallback = await agentDirectory.findDirectoryAgent("optimist");
    assert.ok(fallback);
    assert.equal(fallback.track, "council");
    assert.equal(fallback.address, VALID_ADDRESS_2);
    assert.equal(dirState.listRecordsCalls, 0);
  });

  it("returns null for unknown ids and tolerates getAgentRecord failures", async () => {
    process.env.ORACLE_PUBLIC = VALID_ADDRESS_1;
    dirState.getRecordImpl = async () => {
      throw new Error("postgres timeout");
    };

    assert.equal(await agentDirectory.findDirectoryAgent("unknown-agent"), null);
    const oracle = await agentDirectory.findDirectoryAgent("oracle");
    assert.ok(oracle);
    assert.equal(oracle.id, "oracle");
    assert.equal(dirState.listRecordsCalls, 0);
  });
});
