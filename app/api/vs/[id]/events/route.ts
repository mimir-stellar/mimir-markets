import { NextRequest, NextResponse } from "next/server";

import {
  parseInviteKey,
  parsePositiveIntegerParam,
  parseStreamToken,
} from "@/lib/server/api-validation";
import { apiError, type ApiErrorResult } from "@/lib/api/errors";
import { clientIpFrom } from "@/lib/api/origin";
import { authorizeRequest } from "@/lib/api/policy";
import {
  detectVsIndexChange,
  formatSseComment,
  formatSseEvent,
  formatSseRetry,
  SSE_HEARTBEAT_INTERVAL_MS,
  SSE_MAX_DURATION_MS,
  SSE_POLL_INTERVAL_MS,
  SSE_RETRY_MS,
  resolveClientAddress,
  VsStreamLimiter,
  type VsIndexFingerprint,
} from "@/lib/vs-events";
import {
  getVsIndexFingerprint,
  isIndexedVsPrivate,
} from "@/lib/server/vs-events";
import { getVsWithInvite } from "@/lib/server/vs-index";
import {
  issueVsStreamToken,
  verifyVsStreamToken,
} from "@/lib/server/vs-stream-token";

export const dynamic = "force-dynamic";

// Per-instance cap on concurrent streams per client address (issue #1212);
// see SSE_MAX_STREAMS_PER_CLIENT in lib/vs-events.ts for the documented cap.
const streamLimiter = new VsStreamLimiter();

function refuse(err: ApiErrorResult) {
  return NextResponse.json(err.body, {
    status: err.status,
    headers: { ...err.headers, "Cache-Control": "no-store" },
  });
}

/**
 * Exchange a private claim's long-lived invite key (sent via `x-invite-key`
 * header or JSON `{ inviteKey }` body, never in query strings) for a
 * short-lived HMAC-signed stream token usable on `GET /api/vs/[id]/events?token=...`.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const vsId = parsePositiveIntegerParam(id);
    if (!vsId) {
      return refuse(apiError("invalid_request", "Invalid VS id", { field: "id" }));
    }

    if (new URL(request.url).searchParams.has("invite")) {
      return refuse(
        apiError(
          "invalid_request",
          "Invite keys are not accepted in query strings; send x-invite-key header or JSON body",
          { field: "invite" }
        )
      );
    }

    const headerInviteRaw = request.headers.get("x-invite-key");
    let bodyInviteRaw: string | null = null;
    const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

    if (headerInviteRaw === null || contentType.includes("application/json")) {
      const rawText = await request.text();
      if (rawText.trim().length > 0) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return refuse(
            apiError("invalid_request", "Invalid JSON body", { field: "inviteKey" })
          );
        }

        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return refuse(
            apiError("invalid_request", "Invalid JSON body", { field: "inviteKey" })
          );
        }

        const record = parsed as Record<string, unknown>;
        if ("inviteKey" in record) {
          if (typeof record.inviteKey !== "string") {
            return refuse(
              apiError("invalid_request", "Invalid invite key", { field: "inviteKey" })
            );
          }
          bodyInviteRaw = record.inviteKey;
        }
      }
    }

    if (
      headerInviteRaw !== null &&
      bodyInviteRaw !== null &&
      headerInviteRaw.trim() !== bodyInviteRaw.trim()
    ) {
      return refuse(
        apiError(
          "invalid_request",
          "Conflicting invite keys in header and body",
          { field: "inviteKey" }
        )
      );
    }

    const rawInvite = headerInviteRaw ?? bodyInviteRaw;
    const inviteField = headerInviteRaw !== null ? "x-invite-key" : "inviteKey";
    const inviteKey = parseInviteKey(rawInvite);
    if (inviteKey === null || inviteKey === "") {
      return refuse(
        apiError("invalid_request", "Invalid invite key", { field: inviteField })
      );
    }

    // Invite keys are guessable by brute force only if guesses are free.
    const gate = await authorizeRequest("public_read", {
      route: "/api/vs/[id]/events",
      ip: clientIpFrom(request.headers),
    });
    if (!gate.allowed && gate.error) {
      return refuse(gate.error);
    }

    const privateItem = await getVsWithInvite(vsId, inviteKey);
    if (!privateItem) {
      return refuse(apiError("not_found", "VS not found"));
    }

    const issued = issueVsStreamToken(vsId);
    return NextResponse.json(issued, {
      status: 200,
      headers: {
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        Vary: "x-invite-key",
      },
    });
  } catch {
    return refuse(apiError("internal_error", "Unable to issue stream token"));
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  let releaseSlot: (() => void) | null = null;
  try {
    const { id } = await params;
    const vsId = parsePositiveIntegerParam(id);
    if (!vsId) {
      return refuse(apiError("invalid_request", "Invalid VS id", { field: "id" }));
    }

    const searchParams = new URL(request.url).searchParams;
    if (searchParams.has("invite")) {
      return refuse(
        apiError(
          "invalid_request",
          "Invite keys are not accepted in query strings; exchange via POST /api/vs/[id]/events for a short-lived stream token",
          { field: "invite" }
        )
      );
    }

    const streamToken = parseStreamToken(searchParams.get("token"));
    if (streamToken === null) {
      return refuse(
        apiError("invalid_request", "Invalid stream token", { field: "token" })
      );
    }

    let tokenExpiresAt: number | null = null;
    if (streamToken) {
      const verdict = verifyVsStreamToken(streamToken, vsId);
      if (!verdict.ok) {
        switch (verdict.reason) {
          case "malformed":
            return refuse(
              apiError("invalid_request", "Invalid stream token", { field: "token" })
            );
          case "invalid_signature":
            return refuse(apiError("unauthenticated", "Invalid stream token"));
          case "expired":
            return refuse(apiError("request_expired", "Stream token has expired"));
          case "claim_mismatch":
            return refuse(
              apiError("forbidden", "Stream token does not match requested VS")
            );
        }
      }
      tokenExpiresAt = verdict.claims.exp;
    } else if (await isIndexedVsPrivate(vsId)) {
      return refuse(apiError("not_found", "VS not found"));
    }

    releaseSlot = streamLimiter.tryAcquire(
      resolveClientAddress(request.headers)
    );
    if (!releaseSlot) {
      return refuse(
        apiError(
          "rate_limited",
          "Too many concurrent event streams for this client"
        )
      );
    }

    const release = releaseSlot;
    const maxDurationMs =
      tokenExpiresAt !== null
        ? Math.max(0, Math.min(SSE_MAX_DURATION_MS, tokenExpiresAt - Date.now()))
        : SSE_MAX_DURATION_MS;
    const encoder = new TextEncoder();
    let pollIntervalId: NodeJS.Timeout | null = null;
    let heartbeatIntervalId: NodeJS.Timeout | null = null;
    let maxDurationTimeoutId: NodeJS.Timeout | null = null;
    let isStreamClosed = false;

    const stream = new ReadableStream({
      async start(controller) {
        function cleanup() {
          release();
          if (isStreamClosed) return;
          isStreamClosed = true;
          if (pollIntervalId) {
            clearInterval(pollIntervalId);
            pollIntervalId = null;
          }
          if (heartbeatIntervalId) {
            clearInterval(heartbeatIntervalId);
            heartbeatIntervalId = null;
          }
          if (maxDurationTimeoutId) {
            clearTimeout(maxDurationTimeoutId);
            maxDurationTimeoutId = null;
          }
        }

        function safeSend(text: string) {
          if (isStreamClosed) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            cleanup();
          }
        }

        function safeClose() {
          if (isStreamClosed) return;
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed
          }
        }

        request.signal.addEventListener("abort", () => {
          cleanup();
          try {
            controller.close();
          } catch {
            // Already closed
          }
        });

        // 1. Send client reconnection delay and connection acknowledgement
        safeSend(formatSseRetry(SSE_RETRY_MS));
        safeSend(formatSseComment("connected"));

        // 2. Read initial index fingerprint
        let lastFingerprint: VsIndexFingerprint | null;
        try {
          lastFingerprint = await getVsIndexFingerprint(vsId);
        } catch {
          safeClose();
          return;
        }

        if (isStreamClosed) return;

        // 3. Cheap index polling loop
        pollIntervalId = setInterval(async () => {
          if (isStreamClosed) return;
          try {
            const currentFingerprint = await getVsIndexFingerprint(vsId);
            if (!currentFingerprint) return;

            const change = detectVsIndexChange(lastFingerprint, currentFingerprint);
            if (change.hasChanged) {
              lastFingerprint = currentFingerprint;
              const payload = {
                type: "change",
                claimId: vsId,
                updatedAt: currentFingerprint.updatedAt,
                reasoningCount: currentFingerprint.reasoningCount,
                reason: change.reason,
              };
              safeSend(formatSseEvent("message", payload));
            }
          } catch {
            // Drop transient query errors without terminating the stream
          }
        }, SSE_POLL_INTERVAL_MS);

        // 4. Periodic keep-alive heartbeats to prevent proxy/gateway timeouts
        heartbeatIntervalId = setInterval(() => {
          if (isStreamClosed) return;
          safeSend(formatSseComment("heartbeat"));
        }, SSE_HEARTBEAT_INTERVAL_MS);

        // 5. Cleanly close connection at max duration (or token expiry) so the client reconnects
        maxDurationTimeoutId = setTimeout(() => {
          safeClose();
        }, maxDurationMs);
      },
      cancel() {
        release();
        if (!isStreamClosed) {
          isStreamClosed = true;
          if (pollIntervalId) clearInterval(pollIntervalId);
          if (heartbeatIntervalId) clearInterval(heartbeatIntervalId);
          if (maxDurationTimeoutId) clearTimeout(maxDurationTimeoutId);
        }
      },
    });

    const headers: Record<string, string> = {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": streamToken
        ? "private, no-cache, no-transform, no-store"
        : "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    };
    if (streamToken) {
      headers["Referrer-Policy"] = "no-referrer";
    }

    return new Response(stream, {
      status: 200,
      headers,
    });
  } catch {
    releaseSlot?.();
    return refuse(apiError("internal_error", "Unable to open events stream"));
  }
}
