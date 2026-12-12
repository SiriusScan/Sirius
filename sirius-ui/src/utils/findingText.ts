export function isScribeRecord(id: string): boolean {
  return /^(SCRIBE-|SIRIUS-REVIEW-)/i.test(id);
}

// Keep legacy records readable without modifying the original evidence.
export function findingPreview(text: string, limit = 180): string {
  if (text.length <= limit) return text;
  const prefix = text.slice(0, limit - 1).split(/\r?\n/, 1)[0] ?? "";
  return prefix.trimEnd() + "…";
}
