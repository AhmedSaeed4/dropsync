// Pure classification of a clipboard paste for the editorial dropzone (D46.2). Import-free so
// tests load it directly with Node's type stripping (the mentionPickerState.ts precedent).

export type PasteIntent =
  | { kind: 'image' }
  | { kind: 'text'; text: string }
  | { kind: 'none' };

// Images ALWAYS win: the image branch owns any paste carrying an image item, exactly as before
// this feature. Text is only the fallback, and only when it has non-whitespace content. The
// text is returned VERBATIM (multiline, tabs, CRLF, emoji) — callers must never normalize it.
export function classifyClipboardPaste(imageCount: number, text: string): PasteIntent {
  if (imageCount > 0) return { kind: 'image' };
  if (text.trim().length === 0) return { kind: 'none' };
  return { kind: 'text', text };
}
