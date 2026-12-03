export interface KeywordEntry {
  tagId: string;
  keyword: string;
}

function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function findMatchingTagId(
  description: string,
  keywords: KeywordEntry[]
): string | null {
  const safeDesc = normalizeText(description || '');
  if (!safeDesc || !keywords || keywords.length === 0) return null;

  const sorted = [...keywords]
    .map((entry) => ({
      tagId: entry.tagId,
      kw: normalizeText((entry.keyword || '').trim()),
    }))
    .filter((entry) => entry.kw.length > 0)
    .sort((a, b) => b.kw.length - a.kw.length);

  for (const entry of sorted) {
    if (safeDesc.includes(entry.kw)) {
      return entry.tagId;
    }
  }
  return null;
}
