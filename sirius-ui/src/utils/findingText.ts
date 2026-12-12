export function isScribeRecord(id: string): boolean {
  return /^SCRIBE-/i.test(id);
}

// Keep long records readable without modifying the original evidence.
export function findingPreview(raw: string, limit = 180): string {
  const text = raw.trim();
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1).split(/\r?\n/, 1)[0] ?? "";
  return prefix.trimEnd() + "…";
}
