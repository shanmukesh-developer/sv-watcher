import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomBytes } from 'node:crypto';
import { sampledFingerprint, FP_CHUNK, FP_SAMPLES } from '../../electron/services/fingerprint';
import { parseSubtitles } from '../../shared/subtitles';
import { compareMedia, parseClientMsg, sanitizeText, isValidRoomCode, normalizeRoomCode, makeRoomCode } from '../../shared/protocol';
import { findTimestamps, formatTime } from '../../shared/sync';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(process.env.SVW_TEST_TMP ?? tmpdir(), 'svw-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('sampled fingerprint', () => {
  it('ignores the file name, detects content changes in sampled regions, and stays fast for big files', async () => {
    const big = randomBytes(FP_CHUNK * FP_SAMPLES * 3);
    const a = join(dir, 'Movie (2024).mkv');
    const b = join(dir, 'renamed copy.mkv');
    writeFileSync(a, big);
    copyFileSync(a, b);
    const fa = await sampledFingerprint(a);
    const fb = await sampledFingerprint(b);
    expect(fa.fingerprint).toBe(fb.fingerprint);
    expect(fa.size).toBe(big.length);

    const changed = Buffer.from(readFileSync(a));
    changed[10] ^= 0xff; // inside the first sampled chunk
    const c = join(dir, 'changed.mkv');
    writeFileSync(c, changed);
    expect((await sampledFingerprint(c)).fingerprint).not.toBe(fa.fingerprint);

    const truncated = join(dir, 'trunc.mkv');
    writeFileSync(truncated, big.subarray(0, big.length - 1));
    expect((await sampledFingerprint(truncated)).fingerprint).not.toBe(fa.fingerprint);
  });

  it('hashes small files completely', async () => {
    const p = join(dir, 'small.mp3');
    writeFileSync(p, Buffer.from('tiny file'));
    const f1 = await sampledFingerprint(p);
    writeFileSync(p, Buffer.from('tinY file'));
    expect((await sampledFingerprint(p)).fingerprint).not.toBe(f1.fingerprint);
  });
});

describe('compatibility rules', () => {
  const ref = { fingerprint: 'f1', fileName: 'a.mkv', fileSize: 10, durationMs: 6_000_000 };
  it('classifies matched / potential mismatch / incompatible', () => {
    expect(compareMedia(ref, { ...ref, fileName: 'other.mkv' })).toBe('matched');
    expect(compareMedia(ref, { ...ref, fingerprint: 'f2', fileSize: 11, durationMs: 6_001_500 })).toBe('potential_mismatch');
    expect(compareMedia(ref, { ...ref, fingerprint: 'f2', durationMs: 6_010_000 })).toBe('incompatible');
    expect(compareMedia(ref, null)).toBe('no_media');
  });
});

describe('subtitles', () => {
  it('parses SRT (with tags) and VTT', () => {
    const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\n<i>Hello</i> there\r\n\r\n2\r\n00:01:00,250 --> 00:01:02,000\r\nLine one\r\nLine two\r\n';
    expect(parseSubtitles(srt, 'srt')).toEqual([
      { startMs: 1000, endMs: 2500, text: 'Hello there' },
      { startMs: 60250, endMs: 62000, text: 'Line one\nLine two' },
    ]);
    const vtt = 'WEBVTT\n\n00:05.000 --> 00:06.000 align:center\nShort form\n\n01:02:03.004 --> 01:02:04.000\nLong form';
    const v = parseSubtitles(vtt, 'vtt');
    expect(v[0]).toEqual({ startMs: 5000, endMs: 6000, text: 'Short form' });
    expect(v[1].startMs).toBe(3_723_004);
  });
  it('parses ASS dialogue and strips override tags, keeping commas in text', () => {
    const ass = '[Script Info]\nTitle: x\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:10.50,0:00:12.00,Default,,0,0,0,,{\\i1}Wait,{\\i0} what?\\NNo way';
    expect(parseSubtitles(ass, 'ass')).toEqual([{ startMs: 10_500, endMs: 12_000, text: 'Wait, what?\nNo way' }]);
  });
});

describe('protocol validation', () => {
  it('rejects malformed and oversized frames', () => {
    expect(parseClientMsg('not json')).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'control', cmd: 'DELETE', positionMs: 1 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'control', cmd: 'SEEK', positionMs: -5 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'control', cmd: 'SPEED_CHANGE', positionMs: 0, rate: 50 }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'chat', text: 'x'.repeat(3000) }))).toBeNull();
    expect(parseClientMsg('x'.repeat(300_000))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'signal', to: 'a', data: { kind: 'description', description: { type: 'pranswer', sdp: '' } } }))).toBeNull();
    expect(parseClientMsg(JSON.stringify({ t: 'ping', id: 1, c0: 2 }))).toEqual({ t: 'ping', id: 1, c0: 2 });
  });
  it('sanitizes text', () => {
    expect(sanitizeText('a\u0007b‮c   d', 100)).toBe('a b c d');
    expect(sanitizeText('long text', 4)).toBe('long');
  });
  it('room codes avoid ambiguous characters', () => {
    for (let i = 0; i < 50; i++) {
      const c = makeRoomCode((n) => Math.floor(Math.random() * n));
      expect(isValidRoomCode(c)).toBe(true);
      expect(c).not.toMatch(/[01OIL]/);
    }
    expect(normalizeRoomCode(' k7q-f2m ')).toBe('K7QF2M');
  });
});

describe('chat timestamps', () => {
  it('finds h:mm:ss and mm:ss but not other numbers', () => {
    const t = findTimestamps('Jump to 01:25:30 or 5:07, not 12:345 or 3.14 or 10:61');
    expect(t.map((x) => x.text)).toEqual(['01:25:30', '5:07']);
    expect(t[0].ms).toBe((3600 + 25 * 60 + 30) * 1000);
    expect(formatTime(t[0].ms)).toBe('1:25:30');
    expect(formatTime(65_000)).toBe('1:05');
  });
});
