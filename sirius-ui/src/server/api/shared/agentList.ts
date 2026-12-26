function isAgentList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}

export async function readAgentList(
  cached: string | null,
  readLegacy: (timeoutMs: number) => Promise<unknown>
): Promise<string[]> {
  // The engine leaves the key absent when no agents are connected.
  if (cached === null) return [];
  try {
    const ids: unknown = JSON.parse(cached);
    if (isAgentList(ids)) return ids;
  } catch {
    // Older writers may have left an incompatible value.
  }

  const legacy = await readLegacy(2000);
  if (!isAgentList(legacy)) throw new Error("Invalid agent list response");
  return legacy;
}
