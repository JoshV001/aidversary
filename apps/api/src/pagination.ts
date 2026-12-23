import { ApiError } from "./errors";

export type PageQuery = { cursor?: string; limit?: string };

export function pageParams(query: PageQuery): { limit: number; cursor: { createdAt: string; id: string } | null } {
  let limit = 50;
  if (query.limit !== undefined) {
    const parsed = Number(query.limit);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
      throw new ApiError("VALIDATION", "limit must be an integer from 1 to 200", 400);
    }
    limit = parsed;
  }
  if (!query.cursor) return { limit, cursor: null };
  try {
    const decoded = JSON.parse(Buffer.from(query.cursor, "base64url").toString("utf8")) as {
      createdAt?: string;
      id?: string;
    };
    if (!decoded.createdAt || !decoded.id) throw new Error("incomplete cursor");
    return { limit, cursor: { createdAt: decoded.createdAt, id: decoded.id } };
  } catch {
    throw new ApiError("VALIDATION", "cursor is invalid", 400);
  }
}

export function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAt.toISOString(), id }), "utf8").toString("base64url");
}

export function cursorWhere(cursor: { createdAt: string; id: string } | null): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  const createdAt = new Date(cursor.createdAt);
  return {
    OR: [{ createdAt: { lt: createdAt } }, { AND: [{ createdAt }, { id: { lt: cursor.id } }] }],
  };
}

export function pageResult<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const last = items[items.length - 1];
  return { items, nextCursor: hasMore && last ? encodeCursor(last.createdAt, last.id) : null };
}
