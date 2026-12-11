// Pure synchronization math: clock-offset estimation, expected playback position and drift correction policy.
import type { PlaybackState } from './protocol';

export interface ClockSample {
  offsetMs: number; // serverClock - localClock
  rttMs: number;
  at: number; // local time the sample was taken
}

/**
 * NTP-style estimator. For each ping we know c0 (client send), s1 (server receive), s2 (server send), c3 (client receive).
 *   rtt    = (c3 - c0) - (s2 - s1)
 *   offset = ((s1 - c0) + (s2 - c3)) / 2
 * We keep a sliding window and trust the samples with the lowest RTT (least queuing delay => least asymmetric error).
 */
export class ClockEstimator {
  private samples: ClockSample[] = [];
  constructor(private readonly windowSize = 30, private readonly bestCount = 5) {}

  addSample(c0: number, s1: number, s2: number, c3: number): ClockSample | null {
    const rtt = c3 - c0 - (s2 - s1);
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 5_000) return null;
    const sample: ClockSample = { offsetMs: (s1 - c0 + (s2 - c3)) / 2, rttMs: rtt, at: c3 };
    this.samples.push(sample);
    if (this.samples.length > this.windowSize) this.samples.shift();
    return sample;
  }

  get ready(): boolean {
    return this.samples.length >= 3;
  }
  get sampleCount(): number {
    return this.samples.length;
  }

  private best(): ClockSample[] {
    return [...this.samples].sort((a, b) => a.rttMs - b.rttMs).slice(0, this.bestCount);
  }

  /** Median offset of the lowest-RTT samples. */
  get offsetMs(): number {
    const b = this.best();
    if (!b.length) return 0;
    const offs = b.map((s) => s.offsetMs).sort((x, y) => x - y);
    const mid = Math.floor(offs.length / 2);
    return offs.length % 2 ? offs[mid] : (offs[mid - 1] + offs[mid]) / 2;
  }

  get rttMs(): number | null {
    if (!this.samples.length) return null;
    const recent = this.samples.slice(-8).map((s) => s.rttMs).sort((a, b) => a - b);
    return recent[Math.floor(recent.length / 2)];
  }

  /** Standard deviation of RTT across the window. */
  get jitterMs(): number | null {
    if (this.samples.length < 2) return null;
    const r = this.samples.map((s) => s.rttMs);
    const mean = r.reduce((a, b) => a + b, 0) / r.length;
    return Math.sqrt(r.reduce((a, b) => a + (b - mean) ** 2, 0) / r.length);
  }

  toServer(localMs: number): number {
    return localMs + this.offsetMs;
  }
  toLocal(serverMs: number): number {
    return serverMs - this.offsetMs;
  }
  reset(): void {
    this.samples = [];
  }
}

/** Where the authoritative timeline says playback should be at a given server time. */
export function expectedPositionMs(state: PlaybackState, serverNowMs: number, durationMs?: number): number {
  let p = state.anchorPositionMs;
  if (state.playing && serverNowMs > state.anchorServerMs) p += (serverNowMs - state.anchorServerMs) * state.rate;
  if (p < 0) p = 0;
  if (durationMs && durationMs > 0 && p > durationMs) p = durationMs;
  return p;
}

/** True while a scheduled PLAY has not reached its execution time yet. */
export function isPendingStart(state: PlaybackState, serverNowMs: number): boolean {
  return state.playing && serverNowMs < state.anchorServerMs;
}

export interface DriftPolicy {
  deadbandMs: number; // below: no correction
  subtleMs: number; // deadband..subtle: subtle speed change
  strongMs: number; // subtle..strong: stronger speed change; above: seek
  subtleRateDelta: number;
  strongRateDelta: number;
  settleMs: number; // stop correcting once inside this
  seekCooldownMs: number;
}

export const DEFAULT_DRIFT_POLICY: DriftPolicy = {
  deadbandMs: 40,
  subtleMs: 120,
  strongMs: 300,
  subtleRateDelta: 0.03,
  strongRateDelta: 0.08,
  settleMs: 20,
  seekCooldownMs: 2_500,
};

export type Correction =
  | { action: 'none'; rate: number }
  | { action: 'rate'; rate: number; level: 'subtle' | 'strong' }
  | { action: 'seek'; toMs: number };

/**
 * Decide how to correct a drift. driftMs = actual - expected (positive = we are ahead).
 * `correcting` gives hysteresis: once we start nudging the rate we keep going until we are inside settleMs,
 * which avoids flapping on the deadband edge.
 */
export function decideCorrection(
  driftMs: number,
  baseRate: number,
  expectedMs: number,
  opts: { policy?: DriftPolicy; correcting?: boolean; msSinceLastSeek?: number } = {},
): Correction {
  const p = opts.policy ?? DEFAULT_DRIFT_POLICY;
  const a = Math.abs(driftMs);
  const sinceSeek = opts.msSinceLastSeek ?? Infinity;

  if (a > p.strongMs) {
    if (sinceSeek >= p.seekCooldownMs) return { action: 'seek', toMs: Math.max(0, expectedMs) };
    // inside cooldown: fall back to strong rate correction rather than seeking repeatedly
    return { action: 'rate', rate: clampRate(baseRate * (1 - Math.sign(driftMs) * p.strongRateDelta)), level: 'strong' };
  }
  const threshold = opts.correcting ? p.settleMs : p.deadbandMs;
  if (a <= threshold) return { action: 'none', rate: baseRate };
  if (a <= p.subtleMs) return { action: 'rate', rate: clampRate(baseRate * (1 - Math.sign(driftMs) * p.subtleRateDelta)), level: 'subtle' };
  return { action: 'rate', rate: clampRate(baseRate * (1 - Math.sign(driftMs) * p.strongRateDelta)), level: 'strong' };
}

function clampRate(r: number): number {
  return Math.min(4, Math.max(0.25, Math.round(r * 1000) / 1000));
}

// ---------------- time formatting / chat timestamps ----------------
export function formatTime(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export interface TimestampToken {
  text: string;
  ms: number;
  index: number;
}

/** Find timestamps like 1:25:30, 01:25:30, 25:30 in chat text. */
export function findTimestamps(text: string): TimestampToken[] {
  const out: TimestampToken[] = [];
  const re = /(?<![\d:])(?:(\d{1,2}):)?([0-5]?\d):([0-5]\d)(?![\d:])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const h = m[1] ? Number(m[1]) : 0;
    const ms = ((h * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
    out.push({ text: m[0], ms, index: m.index });
  }
  return out;
}
