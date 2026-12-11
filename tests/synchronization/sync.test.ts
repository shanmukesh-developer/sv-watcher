import { describe, it, expect } from 'vitest';
import { ClockEstimator, decideCorrection, expectedPositionMs, isPendingStart, DEFAULT_DRIFT_POLICY } from '../../shared/sync';
import type { PlaybackState } from '../../shared/protocol';

const st = (p: Partial<PlaybackState>): PlaybackState => ({ version: 1, seq: 1, playing: true, rate: 1, anchorServerMs: 1000, anchorPositionMs: 0, lastCommand: 'PLAY', issuedBy: 'h', ...p });

// deterministic PRNG
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

describe('ClockEstimator', () => {
  it('recovers a large clock offset under asymmetric jittery network delay', () => {
    const r = rng(7);
    const trueOffset = 123_456.7; // server clock is ahead by ~2 minutes
    const est = new ClockEstimator();
    let local = 10_000;
    for (let i = 0; i < 30; i++) {
      const up = 2 + r() * 25 + (r() < 0.15 ? 80 : 0); // occasional queuing spikes
      const down = 2 + r() * 25;
      const proc = r() * 2;
      const c0 = local;
      const s1 = c0 + up + trueOffset;
      const s2 = s1 + proc;
      const c3 = c0 + up + proc + down;
      est.addSample(c0, s1, s2, c3);
      local += 120;
    }
    expect(est.ready).toBe(true);
    expect(Math.abs(est.offsetMs - trueOffset)).toBeLessThan(10);
    expect(est.rttMs).toBeGreaterThan(0);
    expect(est.jitterMs).not.toBeNull();
    expect(est.toLocal(est.toServer(5000))).toBeCloseTo(5000, 6);
  });

  it('rejects impossible samples', () => {
    const est = new ClockEstimator();
    expect(est.addSample(100, 50, 60, 90)).toBeNull(); // negative rtt
    expect(est.addSample(0, 0, 0, 10_000)).toBeNull(); // absurd rtt
  });
});

describe('expectedPositionMs', () => {
  it('advances with rate after the anchor and clamps to duration', () => {
    expect(expectedPositionMs(st({}), 500)).toBe(0); // before scheduled start
    expect(expectedPositionMs(st({}), 3000)).toBe(2000);
    expect(expectedPositionMs(st({ rate: 1.5 }), 3000)).toBe(3000);
    expect(expectedPositionMs(st({ playing: false, anchorPositionMs: 4200 }), 99_999)).toBe(4200);
    expect(expectedPositionMs(st({}), 1_000_000, 60_000)).toBe(60_000);
    expect(isPendingStart(st({}), 999)).toBe(true);
    expect(isPendingStart(st({}), 1001)).toBe(false);
  });
});

describe('decideCorrection (policy 40 / 120 / 300 ms)', () => {
  it('does nothing inside the deadband', () => {
    expect(decideCorrection(25, 1, 10_000).action).toBe('none');
    expect(decideCorrection(-39, 1, 10_000).action).toBe('none');
  });
  it('uses a subtle speed change between 40 and 120 ms, in the right direction', () => {
    const ahead = decideCorrection(80, 1, 10_000);
    expect(ahead).toMatchObject({ action: 'rate', level: 'subtle' });
    if (ahead.action === 'rate') expect(ahead.rate).toBeLessThan(1);
    const behind = decideCorrection(-80, 1, 10_000);
    if (behind.action === 'rate') expect(behind.rate).toBeGreaterThan(1);
  });
  it('uses a stronger speed change between 120 and 300 ms', () => {
    expect(decideCorrection(200, 1, 10_000)).toMatchObject({ action: 'rate', level: 'strong' });
  });
  it('seeks above 300 ms, but not repeatedly inside the cooldown', () => {
    expect(decideCorrection(500, 1, 10_000, { msSinceLastSeek: 10_000 })).toEqual({ action: 'seek', toMs: 10_000 });
    expect(decideCorrection(500, 1, 10_000, { msSinceLastSeek: 500 })).toMatchObject({ action: 'rate', level: 'strong' });
  });
  it('has hysteresis: keeps correcting until within the settle band', () => {
    expect(decideCorrection(30, 1, 0, { correcting: true }).action).toBe('rate');
    expect(decideCorrection(15, 1, 0, { correcting: true }).action).toBe('none');
  });
  it('scales the correction around a non-1x base rate', () => {
    const c = decideCorrection(-60, 2, 0);
    if (c.action === 'rate') expect(c.rate).toBeCloseTo(2 * (1 + DEFAULT_DRIFT_POLICY.subtleRateDelta), 3);
  });
});

describe('closed-loop simulation', () => {
  it('two simulated players with different clocks and startup latency converge below 40 ms', () => {
    const r = rng(42);
    const serverStartAt = 5_000;
    const state = st({ anchorServerMs: serverStartAt, anchorPositionMs: 60_000 });
    type Sim = { offset: number; startLatency: number; clockSkew: number; pos: number; rate: number; started: boolean; lastSeek: number; correcting: boolean };
    const players: Sim[] = [
      { offset: -2500, startLatency: 180, clockSkew: 1.0002, pos: 60_000, rate: 1, started: false, lastSeek: -1e9, correcting: false },
      { offset: 7300, startLatency: 40, clockSkew: 0.9997, pos: 60_000, rate: 1, started: false, lastSeek: -1e9, correcting: false },
    ];
    const dt = 50;
    const finals: number[] = [];
    for (const p of players) {
      for (let t = 0; t <= 60_000; t += dt) {
        const serverNow = t;
        // decoder: starts after its latency once the scheduled time arrives
        if (!p.started && serverNow >= serverStartAt + p.startLatency) p.started = true;
        if (p.started) p.pos += dt * p.rate * p.clockSkew;
        if (t % 200 === 0 && serverNow > serverStartAt) {
          const expected = expectedPositionMs(state, serverNow);
          const measured = p.pos + (r() - 0.5) * 8; // measurement noise
          const c = decideCorrection(measured - expected, 1, expected, { correcting: p.correcting, msSinceLastSeek: t - p.lastSeek });
          if (c.action === 'seek') {
            p.pos = c.toMs + 30; // imperfect seek
            p.lastSeek = t;
            p.rate = 1;
          } else {
            p.correcting = c.action === 'rate';
            p.rate = c.rate;
          }
        }
      }
      finals.push(p.pos - expectedPositionMs(state, 60_000));
    }
    for (const d of finals) expect(Math.abs(d)).toBeLessThan(40);
    expect(Math.abs(finals[0] - finals[1])).toBeLessThan(50);
  });
});
