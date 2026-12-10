import { TRPCError } from "@trpc/server";

const UNSAFE_PATH_SEGMENT_CHARS = /[\s\x00-\x1f\x7f/\\?#%]/;
const MAX_PATH_SEGMENT_LENGTH = 256;

/**
 * Validates that a dynamic parameter can be safely interpolated as a single
 * upstream URL path segment. Rejects empty strings, `.`, `..` (and any `..`
 * traversal substring), `/`, `\`, `?`, `#`, `%`, whitespace, and ASCII control
 * characters.
 */
export function isValidPathSegment(value: string): boolean {
  if (!value || value.length > MAX_PATH_SEGMENT_LENGTH) return false;
  if (value === "." || value === ".." || value.includes("..")) return false;
  return !UNSAFE_PATH_SEGMENT_CHARS.test(value);
}

/**
 * Validates and encodes a single URL path segment for upstream `sirius-api`
 * requests. Preserves valid RFC 3986 `pchar` characters `:` and `+` unencoded
 * so Go Fiber (`UnescapePath: false`) matches `c.Params(...)` directly.
 */
export function encodePathSegment(value: string, label = "identifier"): string {
  if (!isValidPathSegment(value)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `Invalid ${label}`,
    });
  }
  return encodeURIComponent(value).replace(/%3A/gi, ":").replace(/%2B/gi, "+");
}
