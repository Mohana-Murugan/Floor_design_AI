// Text layout for Label (text) elements: measuring and word-wrapping.

/** Default font size for new text labels, in plan units. */
export const DEFAULT_FONT_SIZE = 16;
/** Distance between lines, as a multiple of the font size. */
export const LINE_HEIGHT = 1.25;
/** Same font stack as the `.label` CSS class, so measurements match what's drawn. */
const FONT_FAMILY = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

export interface TextStyle { fontSize: number; bold: boolean; italic: boolean }

export const fontWeight = (bold: boolean) => (bold ? 700 : 500);

let ctx: CanvasRenderingContext2D | null | undefined;

/** Width of `text` in the given style, using the browser's real font metrics (rough estimate as a fallback). */
export function measureText(text: string, { fontSize, bold, italic }: TextStyle): number {
  if (ctx === undefined) ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
  if (!ctx) return text.length * fontSize * (bold ? 0.6 : 0.55);
  ctx.font = `${italic ? 'italic ' : ''}${fontWeight(bold)} ${fontSize}px ${FONT_FAMILY}`;
  return ctx.measureText(text).width;
}

/** Break one word that is wider than `maxWidth` into pieces that fit. */
function splitLongWord(word: string, maxWidth: number, style: TextStyle): string[] {
  const parts: string[] = [];
  let cur = '';
  for (const ch of word) {
    if (cur && measureText(cur + ch, style) > maxWidth) { parts.push(cur); cur = ch; } else cur += ch;
  }
  if (cur) parts.push(cur);
  return parts;
}

/**
 * Split text into lines. Typed line breaks are always kept. With `maxWidth`, lines also wrap
 * at spaces to fit, and words longer than a whole line are split.
 */
export function layoutText(text: string, style: TextStyle, maxWidth?: number): string[] {
  const paragraphs = text.split('\n');
  if (!maxWidth || maxWidth <= 0) return paragraphs;
  const lines: string[] = [];
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { lines.push(''); continue; }
    let line = '';
    for (const word of words) {
      const pieces = measureText(word, style) > maxWidth ? splitLongWord(word, maxWidth, style) : [word];
      for (const piece of pieces) {
        const candidate = line ? `${line} ${piece}` : piece;
        if (line && measureText(candidate, style) > maxWidth) { lines.push(line); line = piece; } else line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}
