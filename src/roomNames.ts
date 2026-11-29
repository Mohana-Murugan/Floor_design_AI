// Read the room names printed on a floor plan. Runs in the browser, so no API key is needed.

import { createWorker, PSM, type Word } from 'tesseract.js';

export interface RoomName {
  /** Name as printed, e.g. "KITCHEN". */
  name: string;
  /** Center of that name, as a fraction of the image width and height. */
  x: number;
  y: number;
}

const TITLE = /^(ground|floor|plan|scale|mts|mts\.|drawing|sheet)$/i;

let workerPromise: ReturnType<typeof createWorker> | null = null;

function worker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const created = await createWorker('eng');
      await created.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      return created;
    })();
  }
  return workerPromise;
}

function isNameWord(text: string): boolean {
  return /[A-Za-z]{2,}/.test(text) && !TITLE.test(text);
}

function dotted(text: string): string {
  return /^[A-Za-z]{2}$/.test(text) ? `${text[0]}.${text[1]}.` : text;
}

interface LineWord { text: string; x: number; y: number }

/** Join words that sit on the same printed line. A bare number only joins a name. */
function phrases(words: LineWord[], width: number, height: number): RoomName[] {
  const lines: LineWord[][] = [];
  const sorted = [...words].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const word of sorted) {
    const line = lines.find((group) => Math.abs(group[0].y - word.y) <= 14);
    if (line) line.push(word);
    else lines.push([word]);
  }
  const names: RoomName[] = [];
  for (const line of lines) {
    line.sort((a, b) => a.x - b.x);
    const clusters: LineWord[][] = [];
    for (const word of line) {
      const last = clusters[clusters.length - 1];
      const prev = last?.[last.length - 1];
      if (!prev || word.x - prev.x > 70) clusters.push([word]);
      else last.push(word);
    }
    for (const cluster of clusters) {
      const named = cluster.filter((word) => isNameWord(word.text));
      if (!named.length) continue;
      const text = dotted(cluster.map((word) => word.text).join(' ').replace(/\s+/g, ' ').trim());
      const x = named.reduce((sum, word) => sum + word.x, 0) / named.length / width;
      const y = named.reduce((sum, word) => sum + word.y, 0) / named.length / height;
      names.push({ name: text, x, y });
    }
  }
  return names;
}

function collectWords(blocks: { paragraphs?: { lines?: { words?: Word[] }[] }[] }[] | null | undefined): Word[] {
  const words: Word[] = [];
  for (const block of blocks ?? []) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) words.push(word);
      }
    }
  }
  return words;
}

/** Room names printed on the drawing, or an empty list when none can be read. */
export async function readRoomNames(file: File): Promise<RoomName[]> {
  try {
    const bitmap = await createImageBitmap(file);
    const width = bitmap.width;
    const height = bitmap.height;
    bitmap.close();
    const engine = await worker();
    const result = await engine.recognize(file, {}, { blocks: true, text: true });
    const raw = collectWords(result.data.blocks);
    const words: LineWord[] = [];
    for (const word of raw) {
      const text = word.text.replace(/[^A-Za-z0-9.]+/g, '');
      if (!text || word.confidence < 55) continue;
      if (!isNameWord(text) && !/^\d{1,2}$/.test(text)) continue;
      const box = word.bbox;
      words.push({
        text,
        x: (box.x0 + box.x1) / 2,
        y: (box.y0 + box.y1) / 2,
      });
    }
    return phrases(words, width, height);
  } catch {
    workerPromise = null;
    return [];
  }
}
