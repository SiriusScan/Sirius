/**
 * ValKey key access rules for the generic store procedures.
 *
 * Only keys the UI legitimately edits are reachable through the generic
 * getValue/setValue procedures. Scribe keys (`scribe:*`) are owned by the
 * scanner and are read only through the dedicated catalog procedures
 * (`getScribeModules`, `getScribeModuleSource`), never through these.
 */
const WRITABLE_KEY_PREFIXES = ["nse:", "currentScan", "agent_scan:"] as const;

export function isWritableKey(key: string): boolean {
  return WRITABLE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function isReadableKey(key: string): boolean {
  return isWritableKey(key);
}
