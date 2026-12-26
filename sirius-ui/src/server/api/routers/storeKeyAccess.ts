/**
 * ValKey key access rules for the generic store procedures.
 *
 * Only keys the UI legitimately edits are reachable through the generic
 * getValue/setValue procedures. Scribe keys (`scribe:*`) are owned by the
 * scanner and are read only through the dedicated catalog procedures
 * (`getScribeModules`, `getScribeModuleSource`), never through these.
 *
 * Scan state is read-only here. The server writes it with compare-and-set.
 */
const WRITABLE_KEY_PREFIXES = ["nse:"] as const;
const READABLE_KEY_PREFIXES = [...WRITABLE_KEY_PREFIXES, "currentScan", "agent_scan:"] as const;

export function isWritableKey(key: string): boolean {
  return WRITABLE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isReadableKey(key: string): boolean {
  return READABLE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}
