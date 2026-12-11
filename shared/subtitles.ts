// Subtitle parsing for the built-in engine: SRT, VTT and ASS/SSA (styling stripped) into timed cues.
// (The MPV engine renders ASS/SSA natively with full styling.)

export interface Cue {
  startMs: number;
  endMs: number;
  text: string;
}

function ts(s: string): number | null {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[.,](\d{1,3})/.exec(s.trim());
  if (!m) return null;
  const h = Number(m[1] ?? 0);
  const ms = Number(m[4].padEnd(3, '0'));
  return ((h * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + ms;
}

export function parseSrtOrVtt(text: string): Cue[] {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}/);
  const cues: Cue[] = [];
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const idx = lines.findIndex((l) => l.includes('-->'));
    if (idx < 0) continue;
    const [a, z] = lines[idx].split('-->');
    const s = ts(a);
    const e = ts(z.split(/\s/).filter(Boolean)[0] ?? '');
    if (s === null || e === null) continue;
    const body = lines.slice(idx + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]*\}/g, '').trim();
    if (body) cues.push({ startMs: s, endMs: e, text: body });
  }
  return cues;
}

function assTs(s: string): number | null {
  const m = /(\d+):(\d{2}):(\d{2})[.](\d{2})/.exec(s.trim());
  if (!m) return null;
  return ((Number(m[1]) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000 + Number(m[4]) * 10;
}

export function parseAss(text: string): Cue[] {
  const lines = text.replace(/\r/g, '').split('\n');
  let format: string[] | null = null;
  let inEvents = false;
  const cues: Cue[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^\[events\]$/i.test(t)) {
      inEvents = true;
      continue;
    }
    if (/^\[.*\]$/.test(t)) {
      inEvents = false;
      continue;
    }
    if (!inEvents) continue;
    if (/^format:/i.test(t)) {
      format = t.slice(7).split(',').map((x) => x.trim().toLowerCase());
      continue;
    }
    if (!/^dialogue:/i.test(t) || !format) continue;
    const parts = t.slice(9).split(',');
    const textIdx = format.indexOf('text');
    const fields = parts.slice(0, textIdx);
    const body = parts.slice(textIdx).join(',');
    const s = assTs(fields[format.indexOf('start')] ?? '');
    const e = assTs(fields[format.indexOf('end')] ?? '');
    if (s === null || e === null) continue;
    const clean = body.replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\h/g, ' ').trim();
    if (clean) cues.push({ startMs: s, endMs: e, text: clean });
  }
  return cues.sort((a, b) => a.startMs - b.startMs);
}

export function parseSubtitles(text: string, ext: string): Cue[] {
  if (ext === 'ass' || ext === 'ssa') return parseAss(text);
  return parseSrtOrVtt(text);
}
