function parseIds(raw: string): string[] | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every((id) => typeof id === "string")) {
      return value;
    }
  } catch {
    // Older writers may have left an incompatible value.
  }
}

export async function readAgentList(
  cached: string | null,
  readLegacy: (timeoutMs: number) => Promise<string>
): Promise<string[]> {
  // The engine leaves the key absent when no agents are connected.
  if (cached === null) return [];
  const ids = parseIds(cached);
  if (ids) return ids;

  const legacy = parseIds(await readLegacy(2000));
  if (!legacy) throw new Error("Invalid agent list response");
  return legacy;
}
