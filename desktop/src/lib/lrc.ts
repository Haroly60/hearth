// LRC parsing: line-synced "[mm:ss.xx]text" (several stamps per line allowed), "[offset:±ms]",
// and enhanced/word-synced "<mm:ss.xx>word" inside a line.

export interface LyricWord {
  t: number; // ms
  text: string;
}
export interface LyricLine {
  t: number; // ms
  text: string;
  words?: LyricWord[];
}
export interface ParsedLyrics {
  lines: LyricLine[];
  synced: boolean;
  wordSynced: boolean;
}

const STAMP = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;

function ms(m: string, s: string, frac?: string): number {
  const f = frac ? Number(frac.padEnd(3, "0").slice(0, 3)) : 0;
  return Number(m) * 60_000 + Number(s) * 1000 + f;
}

export function parseLrc(text: string): ParsedLyrics {
  const lines: LyricLine[] = [];
  let fileOffset = 0;
  let anyStamp = false;
  let anyWord = false;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const off = raw.match(/^\[offset:\s*([+-]?\d+)\s*\]/i);
    if (off) {
      fileOffset = Number(off[1]);
      continue;
    }
    if (/^\[[a-z]+:.*\]$/i.test(raw.trim())) continue; // [ar:], [ti:], [length:] ...
    const stamps = [...raw.matchAll(STAMP)];
    const body = raw.replace(STAMP, "");
    if (!stamps.length) {
      if (body.trim()) lines.push({ t: -1, text: body.trim() });
      continue;
    }
    anyStamp = true;
    let words: LyricWord[] | undefined;
    const wm = [...body.matchAll(WORD)];
    if (wm.length) {
      anyWord = true;
      words = [];
      for (let i = 0; i < wm.length; i++) {
        const start = (wm[i].index ?? 0) + wm[i][0].length;
        const end = i + 1 < wm.length ? (wm[i + 1].index ?? body.length) : body.length;
        const w = body.slice(start, end);
        if (w.trim() || w.length) words.push({ t: ms(wm[i][1], wm[i][2], wm[i][3]), text: w });
      }
    }
    const clean = body.replace(WORD, "").trim();
    for (const st of stamps) lines.push({ t: ms(st[1], st[2], st[3]), text: clean, words });
  }
  // LRC "[offset:+500]" means lyrics are shown 500 ms earlier
  if (fileOffset) for (const l of lines) if (l.t >= 0) {
    l.t -= fileOffset;
    l.words?.forEach((w) => (w.t -= fileOffset));
  }
  if (anyStamp) lines.sort((a, b) => a.t - b.t);
  return { lines: anyStamp ? lines.filter((l) => l.t >= 0) : lines, synced: anyStamp, wordSynced: anyWord };
}

/** Index of the line active at `pos` ms (binary search), -1 before the first line. */
export function activeLine(lines: LyricLine[], pos: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].t <= pos) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}
