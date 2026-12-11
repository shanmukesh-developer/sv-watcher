// Applies the host's authoritative playback timeline to the local engine and keeps it aligned.
import type { PlaybackState } from '../../../shared/protocol';
import { decideCorrection, expectedPositionMs, DEFAULT_DRIFT_POLICY, type DriftPolicy } from '../../../shared/sync';
import type { PlayerEngine } from '../player/engine';
import type { RoomClient } from '../room/RoomClient';
import { localNow } from '../room/RoomClient';

export type SyncStatus = 'idle' | 'waiting' | 'scheduled' | 'in_sync' | 'correcting' | 'seeking' | 'buffering' | 'ended' | 'local';

export interface SyncSnapshot {
  status: SyncStatus;
  driftMs: number | null;
  rttMs: number | null;
  jitterMs: number | null;
  offsetMs: number;
  appliedRate: number;
  correction: string;
}

export class SyncController {
  private state: PlaybackState | null = null;
  private appliedVersion = -1;
  private loop: number | null = null;
  private reportTimer: number | null = null;
  private startTimer: number | null = null;
  private lastSeekAt = 0;
  private correcting = false;
  private drifts: number[] = [];
  private snapshot: SyncSnapshot = { status: 'idle', driftMs: null, rttMs: null, jitterMs: null, offsetMs: 0, appliedRate: 1, correction: 'none' };
  enabled = true;
  onSnapshot?: (s: SyncSnapshot) => void;

  constructor(
    private client: RoomClient,
    private engine: PlayerEngine,
    private durationMs: () => number,
    private policy: DriftPolicy = DEFAULT_DRIFT_POLICY,
  ) {
    this.loop = window.setInterval(() => this.tick(), 200);
    this.reportTimer = window.setInterval(() => this.report(), 1_000);
  }

  setPolicy(p: DriftPolicy) {
    this.policy = p;
  }

  /** Called on every `state` message (commands + PERIODIC_STATE). */
  setState(state: PlaybackState) {
    this.state = state;
    if (state.version !== this.appliedVersion) {
      this.appliedVersion = state.version;
      this.applyCommand(state);
    }
  }

  /** Re-apply after the media (re)loaded or the engine changed. */
  resync() {
    if (this.state) this.applyCommand(this.state);
  }

  private serverNow() {
    return this.client.serverNow();
  }

  private applyCommand(s: PlaybackState) {
    if (!this.enabled) return;
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    this.correcting = false;
    this.drifts = [];
    this.engine.setRate(s.rate);
    const now = this.serverNow();
    if (!s.playing) {
      this.engine.pause();
      const pos = this.engine.positionMs() ?? 0;
      if (Math.abs(pos - s.anchorPositionMs) > 30) this.seek(s.anchorPositionMs);
      this.set({ status: 'idle', correction: 'none', appliedRate: s.rate });
      return;
    }
    if (now < s.anchorServerMs) {
      // SCHEDULED PLAYBACK: pre-roll to the target frame paused, then start at the corrected local time
      this.engine.pause();
      this.seek(s.anchorPositionMs);
      const localExec = this.client.clock.toLocal(s.anchorServerMs);
      const delay = Math.max(0, localExec - localNow());
      this.set({ status: 'scheduled', correction: `start in ${Math.round(delay)} ms` });
      this.startTimer = window.setTimeout(() => {
        this.startTimer = null;
        this.engine.play().catch(() => {});
        this.set({ status: 'in_sync' });
      }, delay);
      return;
    }
    // joining mid-playback (or late command): jump to where everyone is, then let drift control settle it
    const target = expectedPositionMs(s, now, this.durationMs());
    this.seek(target + 60);
    this.engine.play().catch(() => {});
    this.set({ status: 'seeking' });
  }

  private seek(ms: number) {
    this.lastSeekAt = performance.now();
    this.engine.seek(ms);
  }

  private tick() {
    const s = this.state;
    const clock = this.client.clock;
    this.snapshot.rttMs = clock.rttMs;
    this.snapshot.jitterMs = clock.jitterMs;
    this.snapshot.offsetMs = clock.offsetMs;
    if (!s || !this.enabled) {
      this.emit();
      return;
    }
    const now = this.serverNow();
    const dur = this.durationMs();
    if (!s.playing) {
      if (!this.engine.paused) this.engine.pause();
      this.snapshot.driftMs = null;
      this.emit();
      return;
    }
    if (now < s.anchorServerMs) {
      this.emit();
      return;
    }
    const expected = expectedPositionMs(s, now, dur);
    if (dur > 0 && expected >= dur - 50) {
      this.set({ status: 'ended', driftMs: null });
      return;
    }
    if (this.engine.paused && !this.startTimer) {
      // should be playing (e.g. playback stalled, or local pause): rejoin the shared timeline
      this.engine.play().catch(() => {});
    }
    const pos = this.engine.positionMs();
    if (pos === null) return;
    if (performance.now() - this.lastSeekAt < 700) {
      this.set({ status: 'seeking' });
      return; // let the decoder settle after a seek before measuring
    }
    const raw = pos - expected;
    this.drifts.push(raw);
    if (this.drifts.length > 3) this.drifts.shift();
    const drift = [...this.drifts].sort((a, b) => a - b)[Math.floor(this.drifts.length / 2)];
    this.snapshot.driftMs = drift;

    const c = decideCorrection(drift, s.rate, expected, { policy: this.policy, correcting: this.correcting, msSinceLastSeek: performance.now() - this.lastSeekAt });
    if (c.action === 'seek') {
      this.correcting = false;
      this.drifts = [];
      this.engine.setRate(s.rate);
      // aim slightly ahead to absorb seek latency
      this.seek(c.toMs + 80 * s.rate);
      this.set({ status: 'seeking', correction: 'seek', appliedRate: s.rate });
    } else if (c.action === 'rate') {
      this.correcting = true;
      this.engine.setRate(c.rate);
      this.set({ status: 'correcting', correction: `${c.level} ${c.rate.toFixed(3)}x`, appliedRate: c.rate });
    } else {
      this.correcting = false;
      this.engine.setRate(s.rate);
      this.set({ status: 'in_sync', correction: 'none', appliedRate: s.rate });
    }
  }

  private report() {
    const pos = this.engine.positionMs();
    if (pos === null) return;
    this.client.send({ t: 'report', positionMs: Math.round(pos), playing: !this.engine.paused, driftMs: this.snapshot.driftMs === null ? null : Math.round(this.snapshot.driftMs), rttMs: this.client.clock.rttMs });
  }

  private set(p: Partial<SyncSnapshot>) {
    Object.assign(this.snapshot, p);
    this.emit();
  }
  private emit() {
    this.onSnapshot?.({ ...this.snapshot });
  }

  /** What the shared timeline says right now (for the seek bar). */
  sharedPositionMs(): number | null {
    if (!this.state) return null;
    return expectedPositionMs(this.state, this.serverNow(), this.durationMs());
  }

  destroy() {
    if (this.loop) clearInterval(this.loop);
    if (this.reportTimer) clearInterval(this.reportTimer);
    if (this.startTimer) clearTimeout(this.startTimer);
  }
}
