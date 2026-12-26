/**
 * Postgres-backed rate-limit store, loaded lazily by `lib/api/rate-limit.ts`
 * when `RATE_LIMIT_STORE=postgres`. Any load error is logged (redacted) and
 * reported through `/api/health` while falling back to in-memory.
 */
import { createPostgresRateLimitStore } from "@/lib/db";

export const postgresRateLimitStore = createPostgresRateLimitStore();
