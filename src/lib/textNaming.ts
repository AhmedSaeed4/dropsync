// Pure helpers shared by the PASTED-TEXT naming path: the client helper (imageNaming.ts) and
// the /api/text-name route. Import-free so tests load it directly with Node's type stripping
// (the mentionPickerState.ts precedent) — keep it that way.

// Only this many leading characters of a pasted text ever leave the client for naming (D46.4):
// the full content goes into the encrypted drop and nowhere else.
export const TEXT_NAME_PREFIX_CHARS = 2000;

// The existing text-drop default (EditorialTextModal / MobileCreateView) reused as the naming
// fallback: every naming failure still produces a clean, readable drop name.
export const TEXT_SNIPPET_FALLBACK = 'Text snippet';

// Cleans a raw model answer into a drop-safe name: collapse whitespace, strip surrounding
// quotes and Windows-hostile filename characters, drop trailing dots, cap at 60 chars.
// A provider refusal (however worded) must never become a drop name — fall back instead.
// Mirrors /api/image-name's sanitizeName; only the fallback name differs.
export function sanitizeTextName(raw: string): string {
  const cleaned = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["']+|["']+$/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\.+$/, '')
    .slice(0, 60)
    .trim();
  const refusal =
    /^(i'm sorry|sorry|i cannot|i can't|i won't|i am unable|unable)/i.test(cleaned) ||
    /(cannot|can't|won't) (assist|help|analyze|describe|provide)/i.test(cleaned);
  return cleaned.length > 0 && !refusal ? cleaned : TEXT_SNIPPET_FALLBACK;
}
