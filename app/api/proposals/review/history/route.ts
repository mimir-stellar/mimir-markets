/**
 * Public read-only proposal review history endpoint.
 *
 * Exposes recorded proposal review decisions (`accepted`, `rejected`,
 * `superseded`, `expired`) with stable machine-readable reason codes.
 * Every entry is projected through `toPublicProposalReviewHistoryEntry` so
 * privileged actor credentials (reviewer identities, operator keys) and
 * private notes are never returned in public views.
 */

import { NextRequest, NextResponse } from "next/server";
import { apiError, type ApiErrorResult } from "@/lib/api/errors";
import { clientIpFrom } from "@/lib/api/origin";
import { authorizeRequest } from "@/lib/api/policy";
import { isDbConfigured, listProposalReviewHistory } from "@/lib/db";
import {
  isProposalReviewDecision,
  isProposalReviewReasonCode,
  toPublicProposalReviewHistoryEntry,
  type ProposalReviewDecision,
  type ProposalReviewReasonCode,
} from "@/lib/proposal-review-history";
import {
  parseCanonicalLimitParam,
  parseNonNegativeIntegerParam,
} from "@/lib/server/api-validation";

export const runtime = "nodejs";

export const MAX_PROPOSAL_REVIEW_HISTORY_LIMIT = 200;
export const MAX_PROPOSAL_REVIEW_HISTORY_OFFSET = 10_000;

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status });
}

function errorJson(result: ApiErrorResult): NextResponse {
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { ...result.headers, "cache-control": "no-store" },
  });
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const gate = await authorizeRequest("public_read", {
    route: "/api/proposals/review/history",
    ip: clientIpFrom(request.headers),
  });
  if (!gate.allowed && gate.error) {
    return errorJson(gate.error);
  }

  if (!isDbConfigured()) {
    return errorJson(apiError("upstream_unavailable", "Database not configured"));
  }

  const { searchParams } = new URL(request.url);
  const proposalIdRaw = searchParams.get("proposalId")?.trim() || null;
  const decisionRaw = searchParams.get("decision");
  const reasonCodeRaw = searchParams.get("reasonCode");
  const limitRaw = searchParams.get("limit");
  const offsetRaw = searchParams.get("offset");

  let decision: ProposalReviewDecision | null = null;
  if (decisionRaw !== null && decisionRaw !== "") {
    if (!isProposalReviewDecision(decisionRaw)) {
      return errorJson(
        apiError("invalid_request", "Invalid decision parameter", { field: "decision" }),
      );
    }
    decision = decisionRaw;
  }

  let reasonCode: ProposalReviewReasonCode | null = null;
  if (reasonCodeRaw !== null && reasonCodeRaw !== "") {
    if (!isProposalReviewReasonCode(reasonCodeRaw)) {
      return errorJson(
        apiError("invalid_request", "Invalid reasonCode parameter", { field: "reasonCode" }),
      );
    }
    reasonCode = reasonCodeRaw;
  }

  let limit: number | undefined;
  if (limitRaw !== null) {
    const parsedLimit = parseCanonicalLimitParam(limitRaw, MAX_PROPOSAL_REVIEW_HISTORY_LIMIT);
    if (parsedLimit === null) {
      return errorJson(
        apiError(
          "invalid_request",
          `limit must be an integer between 1 and ${MAX_PROPOSAL_REVIEW_HISTORY_LIMIT}`,
          { field: "limit" },
        ),
      );
    }
    limit = parsedLimit;
  }

  let offset: number | undefined;
  if (offsetRaw !== null) {
    const parsedOffset = parseNonNegativeIntegerParam(offsetRaw);
    if (parsedOffset === null || parsedOffset > MAX_PROPOSAL_REVIEW_HISTORY_OFFSET) {
      return errorJson(
        apiError(
          "invalid_request",
          `offset must be an integer between 0 and ${MAX_PROPOSAL_REVIEW_HISTORY_OFFSET}`,
          { field: "offset" },
        ),
      );
    }
    offset = parsedOffset;
  }

  try {
    const result = await listProposalReviewHistory({
      proposalId: proposalIdRaw,
      decision,
      reasonCode,
      limit,
      offset,
    });
    return json({
      history: result.entries.map(toPublicProposalReviewHistoryEntry),
      limit: result.limit,
      offset: result.offset,
    });
  } catch (err) {
    console.error("[proposals/review/history] GET error:", err);
    return errorJson(apiError("internal_error", "Internal server error"));
  }
}
