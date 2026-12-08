import { and, eq, gt, isNull, or } from "drizzle-orm";
import { getHeader } from "h3";
import { getDb } from "../db/client";
import { apiTokens, users } from "../db/schema";
import { sha256Hex } from "../lib/crypto";
import type { H3Event } from "h3";
import type { User } from "../db/schema";

export const API_TOKEN_PREFIX = "orb_";

// Per-instance fixed-window limiter: stops a looping script from burning
// function time. Best effort only (state is not shared across instances).
const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 60_000;
const rateBuckets = new Map<string, { start: number; count: number }>();

function enforceTokenRateLimit(tokenId: string) {
  const now = Date.now();
  let b = rateBuckets.get(tokenId);
  if (!b || now - b.start > RATE_WINDOW_MS) {
    b = { start: now, count: 0 };
    rateBuckets.set(tokenId, b);
    if (rateBuckets.size > 1000) {
      for (const [k, v] of rateBuckets) {
        if (now - v.start > RATE_WINDOW_MS) rateBuckets.delete(k);
      }
    }
  }
  if (++b.count > RATE_LIMIT) {
    throw createError({ statusCode: 429, statusMessage: "rate limit exceeded" });
  }
}

export async function currentUser(event: H3Event) {
  const db = getDb();

  const auth = getHeader(event, "authorization");
  if (auth?.startsWith("Bearer ")) {
    const raw = auth.slice(7).trim();
    if (raw.startsWith(API_TOKEN_PREFIX)) {
      const hashHex = sha256Hex(raw);
      const [row] = await db
        .select({ user: users, token: apiTokens })
        .from(apiTokens)
        .innerJoin(users, eq(users.id, apiTokens.userId))
        .where(
          and(
            eq(apiTokens.tokenHash, hashHex),
            isNull(apiTokens.revokedAt),
            or(
              isNull(apiTokens.expiresAt),
              gt(apiTokens.expiresAt, new Date()),
            ),
          ),
        )
        .limit(1);
      if (row) {
        enforceTokenRateLimit(row.token.id);
        // Fire-and-forget last-used bump, at most once a minute per token.
        const last = row.token.lastUsedAt?.getTime() ?? 0;
        if (Date.now() - last > 60_000) {
          db.update(apiTokens)
            .set({ lastUsedAt: new Date() })
            .where(eq(apiTokens.id, row.token.id))
            .catch(() => {});
        }
        event.context.apiToken = {
          id: row.token.id,
          projectId: row.token.projectId,
          scopes: row.token.scopes ?? [],
        };
        return row.user;
      }
    }
  }

  return null;
}

export type ApiTokenContext = {
  id: string;
  projectId: string | null;
  scopes: string[];
};

export function getTokenContext(event: H3Event): ApiTokenContext | null {
  return (event.context.apiToken as ApiTokenContext | undefined) ?? null;
}

export function ensureTokenScope(event: H3Event, scope: string): void {
  const token = getTokenContext(event);
  if (!token) return;
  if (token.scopes.includes(scope)) return;
  if (token.scopes.includes("write")) return;
  if (scope.endsWith(":read") && token.scopes.includes("read")) return;
  throw createError({ statusCode: 403, statusMessage: `missing scope: ${scope}` });
}

export function ensureTokenProject(event: H3Event, projectId: string): void {
  const token = getTokenContext(event);
  if (!token || !token.projectId) return;
  if (token.projectId !== projectId) {
    throw createError({ statusCode: 403, statusMessage: "token not scoped to this project" });
  }
}

export async function requireAuth(event: H3Event): Promise<void> {
  // The global middleware already resolved the user; avoid a second DB lookup.
  const existing = event.context.user as User | null | undefined;
  if (existing) return;
  const user = await currentUser(event);
  if (!user)
    throw createError({ statusCode: 401, statusMessage: "unauthenticated" });
  event.context.user = user;
}

export async function requireRole(
  event: H3Event,
  ...roles: Array<"owner" | "admin" | "member">
): Promise<void> {
  const user = event.context.user as User | undefined;
  if (!user || !roles.includes(user.role as any)) {
    throw createError({ statusCode: 403, statusMessage: "forbidden" });
  }
}

export function parseBearerToken(
  authHeader: string | undefined,
): string | undefined {
  if (!authHeader?.startsWith("Bearer ")) return undefined;
  return authHeader.slice(7).trim();
}

export function isApiToken(token: string): boolean {
  return token.startsWith(API_TOKEN_PREFIX);
}

export function hashToken(token: string): string {
  return sha256Hex(token);
}

export function createApiTokenSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return (
    API_TOKEN_PREFIX +
    btoa(String.fromCodePoint(...bytes))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "")
  );
}

// Convenience wrappers for server utilities that already have a user in scope.

export default defineEventHandler(async (event) => {
  // Only API routes need auth; skip the DB lookup for everything else and for
  // requests without credentials.
  const path = event.path ?? "";
  if (!path.startsWith("/api/") || !getHeader(event, "authorization")) {
    event.context.user = null;
    return;
  }
  event.context.user = await currentUser(event);
});

export type AuthContext = { user: User };

export async function authenticateOrThrow(event: H3Event): Promise<User> {
  const existing = event.context.user as User | null | undefined;
  if (existing) return existing;
  const user = await currentUser(event);
  if (!user)
    throw createError({ statusCode: 401, statusMessage: "unauthenticated" });
  return user;
}

export function ensureUser(user: User | null | undefined): User {
  if (!user) throw new Error("unauthenticated");
  return user;
}

export function ensureRole(
  user: User | null | undefined,
  ...roles: Array<"owner" | "admin" | "member">
): User {
  const u = ensureUser(user);
  if (!roles.includes(u.role as any)) throw new Error("forbidden");
  return u;
}
