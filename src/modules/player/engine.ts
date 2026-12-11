// Player engines behind one interface, so the sync controller does not care which decoder is used.
//  - Html5Engine: Chromium's decoders (hardware H.264/HEVC/VP9/AV1 when the GPU supports them). No transcoding.
//  - MpvEngine:   real mpv.exe (libmpv/ffmpeg), embedded into the window. Widest format + subtitle support.
import { api, type OpenedMedia, type MpvSnap } from '../../lib/api';
import { parseSubtitles, type Cue } from '../../../shared/subtitles';

export interface Track {
  id: string;
  label: string;
  selected: boolean;
}

export interface EngineInfo {
  durationMs: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  hwdec?: string | null;
}

export type EngineEvent = 'ready' | 'state' | 'tracks' | 'error' | 'ended' | 'cue';

export interface PlayerEngine {
  readonly kind: 'html5' | 'mpv';
  load(media: OpenedMedia): Promise<void>;
  play(): Promise<void>;
  pause(): void;
  seek(ms: number): void;
  setRate(r: number): void;
  /** Best estimate of the current media position (ms). */
  positionMs(): number | null;
  readonly paused: boolean;
  readonly rate: number;
  info(): EngineInfo;
  setVolume(v: number): void; // 0..1
  setMuted(m: boolean): void;
  audioTracks(): Track[];
  selectAudio(id: string): void;
  subtitleTracks(): Track[];
  selectSubtitle(id: string | null): void;
  addSubtitle(): Promise<boolean>;
  setSubDelay(ms: number): void;
  setAudioDelay(ms: number): void;
  readonly supportsAudioDelay: boolean;
  setAspect(a: 'auto' | '16:9' | '4:3' | '21:9' | 'fill'): void;
  currentCue(): string | null;
  on(ev: EngineEvent, cb: (detail?: unknown) => void): () => void;
  destroy(): void;
}

class Emitter {
  private m = new Map<string, Set<(d?: unknown) => void>>();
  on(ev: string, cb: (d?: unknown) => void) {
    if (!this.m.has(ev)) this.m.set(ev, new Set());
    this.m.get(ev)!.add(cb);
    return () => this.m.get(ev)?.delete(cb);
  }
  emit(ev: string, d?: unknown) {
    this.m.get(ev)?.forEach((cb) => cb(d));
  }
}

// ------------------------------------------------------------------ HTML5
interface AudioTrackLike {
  id: string;
  label: string;
  language: string;
  enabled: boolean;
}

export class Html5Engine implements PlayerEngine {
  readonly kind = 'html5' as const;
  readonly supportsAudioDelay = false;
  private ev = new Emitter();
  private subs: { id: string; label: string; cues: Cue[] }[] = [];
  private activeSub: string | null = null;
  private subDelay = 0;
  private fpsEstimate: number | undefined;
  private disposers: (() => void)[] = [];

  constructor(private video: HTMLVideoElement) {
    const on = (name: string, fn: () => void) => {
      video.addEventListener(name, fn);
      this.disposers.push(() => video.removeEventListener(name, fn));
    };
    on('loadedmetadata', () => {
      this.ev.emit('ready');
      this.ev.emit('tracks');
      this.measureFps();
    });
    on('play', () => this.ev.emit('state'));
    on('pause', () => this.ev.emit('state'));
    on('ratechange', () => this.ev.emit('state'));
    on('seeked', () => this.ev.emit('state'));
    on('waiting', () => this.ev.emit('state'));
    on('playing', () => this.ev.emit('state'));
    on('ended', () => this.ev.emit('ended'));
    on('timeupdate', () => this.ev.emit('cue'));
    on('error', () => {
      const code = video.error?.code;
      const msg =
        code === 4
          ? 'UNSUPPORTED_CODEC'
          : code === 3
            ? 'DECODE_ERROR'
            : code === 2
              ? 'MEDIA_UNAVAILABLE'
              : 'PLAYBACK_FAILED';
      this.ev.emit('error', msg);
    });
    video.preservesPitch = true;
  }

  async load(media: OpenedMedia) {
    this.subs = [];
    this.activeSub = null;
    this.video.src = media.url;
    this.video.load();
    await new Promise<void>((resolve, reject) => {
      const ok = () => {
        cleanup();
        resolve();
      };
      const bad = () => {
        cleanup();
        reject(new Error(this.video.error?.code === 4 ? 'UNSUPPORTED_CODEC' : 'PLAYBACK_FAILED'));
      };
      const cleanup = () => {
        this.video.removeEventListener('loadedmetadata', ok);
        this.video.removeEventListener('error', bad);
      };
      this.video.addEventListener('loadedmetadata', ok);
      this.video.addEventListener('error', bad);
    });
    // a file whose video codec Chromium can't decode still "loads" with 0x0 dimensions; flag it
    if (!media.isAudio && this.video.videoWidth === 0) {
      // wait briefly: some containers report dimensions a bit later
      await new Promise((r) => setTimeout(r, 400));
      if (this.video.videoWidth === 0) throw new Error('UNSUPPORTED_VIDEO_CODEC');
    }
  }

  private measureFps() {
    const v = this.video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number; presentedFrames: number }) => void) => number };
    if (!v.requestVideoFrameCallback) return;
    let first: { t: number; f: number } | null = null;
    const step = (_now: number, meta: { mediaTime: number; presentedFrames: number }) => {
      if (!first) first = { t: meta.mediaTime, f: meta.presentedFrames };
      else if (meta.presentedFrames - first.f >= 48 && meta.mediaTime > first.t) {
        const fps = (meta.presentedFrames - first.f) / (meta.mediaTime - first.t);
        const common = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
        this.fpsEstimate = common.reduce((a, b) => (Math.abs(b - fps) < Math.abs(a - fps) ? b : a));
        return;
      }
      v.requestVideoFrameCallback!(step);
    };
    v.requestVideoFrameCallback(step);
  }

  async play() {
    await this.video.play();
  }
  pause() {
    this.video.pause();
  }
  seek(ms: number) {
    this.video.currentTime = Math.max(0, ms / 1000);
  }
  setRate(r: number) {
    if (Math.abs(this.video.playbackRate - r) > 0.0005) this.video.playbackRate = r;
  }
  positionMs() {
    return Number.isFinite(this.video.currentTime) ? this.video.currentTime * 1000 : null;
  }
  get paused() {
    return this.video.paused;
  }
  get rate() {
    return this.video.playbackRate;
  }
  info(): EngineInfo {
    return { durationMs: Number.isFinite(this.video.duration) ? this.video.duration * 1000 : 0, width: this.video.videoWidth || undefined, height: this.video.videoHeight || undefined, fps: this.fpsEstimate };
  }
  setVolume(v: number) {
    this.video.volume = Math.min(1, Math.max(0, v));
  }
  setMuted(m: boolean) {
    this.video.muted = m;
  }
  private nativeAudio(): AudioTrackLike[] {
    const list = (this.video as unknown as { audioTracks?: ArrayLike<AudioTrackLike> }).audioTracks;
    return list ? Array.from(list) : [];
  }
  audioTracks(): Track[] {
    return this.nativeAudio().map((t, i) => ({ id: String(i), label: t.label || t.language || `Track ${i + 1}`, selected: t.enabled }));
  }
  selectAudio(id: string) {
    this.nativeAudio().forEach((t, i) => (t.enabled = String(i) === id));
    this.ev.emit('tracks');
  }
  subtitleTracks(): Track[] {
    return this.subs.map((s) => ({ id: s.id, label: s.label, selected: s.id === this.activeSub }));
  }
  selectSubtitle(id: string | null) {
    this.activeSub = id;
    this.ev.emit('tracks');
    this.ev.emit('cue');
  }
  async addSubtitle() {
    const f = await api.media.openSubtitle();
    if (!f) return false;
    const cues = parseSubtitles(f.text, f.ext);
    if (!cues.length) throw new Error('No subtitles could be read from that file.');
    const id = `ext-${this.subs.length}`;
    this.subs.push({ id, label: f.name, cues });
    this.selectSubtitle(id);
    return true;
  }
  setSubDelay(ms: number) {
    this.subDelay = ms;
    this.ev.emit('cue');
  }
  setAudioDelay() {}
  setAspect(a: 'auto' | '16:9' | '4:3' | '21:9' | 'fill') {
    const v = this.video;
    v.style.objectFit = a === 'fill' ? 'fill' : 'contain';
    v.style.aspectRatio = a === 'auto' || a === 'fill' ? '' : a.replace(':', ' / ');
  }
  currentCue(): string | null {
    const s = this.subs.find((x) => x.id === this.activeSub);
    if (!s) return null;
    const t = this.video.currentTime * 1000 - this.subDelay;
    const hits = s.cues.filter((c) => c.startMs <= t && c.endMs >= t);
    return hits.length ? hits.map((c) => c.text).join('\n') : null;
  }
  on(ev: EngineEvent, cb: (d?: unknown) => void) {
    return this.ev.on(ev, cb);
  }
  destroy() {
    this.disposers.forEach((d) => d());
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
  }
}

// ------------------------------------------------------------------ MPV
export class MpvEngine implements PlayerEngine {
  readonly kind = 'mpv' as const;
  readonly supportsAudioDelay = true;
  private ev = new Emitter();
  private snap: MpvSnap | null = null;
  private pos: { ms: number; at: number } | null = null;
  private poll: number | null = null;
  private offEvent: () => void;
  private _rate = 1;

  constructor() {
    this.offEvent = api.mpv.onEvent((e) => {
      if (e.snap) {
        const hadTracks = JSON.stringify(this.snap?.tracks ?? []);
        this.snap = e.snap;
        if (JSON.stringify(e.snap.tracks) !== hadTracks) this.ev.emit('tracks');
        this.ev.emit('state');
        if (e.snap.eof) this.ev.emit('ended');
      }
      if (e.type === 'loaded') this.ev.emit('ready');
      if (e.type === 'error') this.ev.emit('error', 'PLAYBACK_FAILED');
      if (e.type === 'exit') this.ev.emit('error', 'MPV_EXITED');
    });
  }

  async load(media: OpenedMedia) {
    const ready = new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        off();
        offErr();
        reject(new Error('PLAYBACK_FAILED'));
      }, 20_000);
      const off = this.ev.on('ready', () => {
        clearTimeout(t);
        off();
        offErr();
        resolve();
      });
      const offErr = this.ev.on('error', (m) => {
        clearTimeout(t);
        off();
        offErr();
        reject(new Error(String(m)));
      });
    });
    await api.mpv.load(media.token);
    await ready;
    this.startPolling();
  }

  private startPolling() {
    if (this.poll) clearInterval(this.poll);
    this.poll = window.setInterval(async () => {
      const r = await api.mpv.position().catch(() => null);
      if (r && r.positionMs !== null) {
        this.pos = { ms: r.positionMs, at: performance.now() };
        this.snap = r.snap;
      }
    }, 150);
  }

  async play() {
    await api.mpv.set('pause', false);
  }
  pause() {
    void api.mpv.set('pause', true);
  }
  seek(ms: number) {
    this.pos = { ms, at: performance.now() };
    void api.mpv.seek(ms);
  }
  setRate(r: number) {
    if (Math.abs(this._rate - r) < 0.0005) return;
    this._rate = r;
    void api.mpv.set('speed', r);
  }
  positionMs() {
    if (!this.pos) return null;
    const playing = this.snap && !this.snap.paused && !this.snap.eof;
    return this.pos.ms + (playing ? (performance.now() - this.pos.at) * (this.snap?.speed ?? 1) : 0);
  }
  get paused() {
    return this.snap?.paused ?? true;
  }
  get rate() {
    return this.snap?.speed ?? this._rate;
  }
  info(): EngineInfo {
    const v = this.snap?.tracks.find((t) => t.type === 'video' && t.selected);
    const a = this.snap?.tracks.find((t) => t.type === 'audio' && t.selected);
    return { durationMs: (this.snap?.duration ?? 0) * 1000, width: v?.['demux-w'], height: v?.['demux-h'], fps: v?.['demux-fps'], videoCodec: v?.codec, audioCodec: a?.codec, hwdec: this.snap?.hwdec ?? null };
  }
  setVolume(v: number) {
    void api.mpv.set('volume', Math.round(Math.min(1, Math.max(0, v)) * 100));
  }
  setMuted(m: boolean) {
    void api.mpv.set('mute', m);
  }
  private label(t: MpvSnap['tracks'][number]) {
    return [t.title, t.lang?.toUpperCase(), t.codec].filter(Boolean).join(' · ') || `Track ${t.id}`;
  }
  audioTracks(): Track[] {
    return (this.snap?.tracks ?? []).filter((t) => t.type === 'audio').map((t) => ({ id: String(t.id), label: this.label(t), selected: t.selected }));
  }
  selectAudio(id: string) {
    void api.mpv.set('aid', Number(id));
  }
  subtitleTracks(): Track[] {
    return (this.snap?.tracks ?? []).filter((t) => t.type === 'sub').map((t) => ({ id: String(t.id), label: this.label(t), selected: t.selected }));
  }
  selectSubtitle(id: string | null) {
    void api.mpv.set('sid', id === null ? 'no' : Number(id));
  }
  addSubtitle() {
    return api.mpv.addSub();
  }
  setSubDelay(ms: number) {
    void api.mpv.set('sub-delay', ms / 1000);
  }
  setAudioDelay(ms: number) {
    void api.mpv.set('audio-delay', ms / 1000);
  }
  setAspect(a: 'auto' | '16:9' | '4:3' | '21:9' | 'fill') {
    void api.mpv.set('video-aspect-override', a === 'auto' || a === 'fill' ? 'no' : a);
  }
  currentCue() {
    return null; // mpv renders subtitles itself
  }
  on(ev: EngineEvent, cb: (d?: unknown) => void) {
    return this.ev.on(ev, cb);
  }
  destroy() {
    if (this.poll) clearInterval(this.poll);
    this.offEvent();
    void api.mpv.rect(null);
    void api.mpv.destroy();
  }
}

export function engineErrorText(code: string): { title: string; detail: string } {
  switch (code) {
    case 'UNSUPPORTED_CODEC':
    case 'UNSUPPORTED_VIDEO_CODEC':
      return { title: 'This video format is not supported by the built-in engine', detail: 'Switch to the MPV engine in Settings → Video for MKV/HEVC/AV1 files and embedded subtitles, or choose another copy of the movie.' };
    case 'DECODE_ERROR':
      return { title: 'The movie could not be decoded', detail: 'The file may be damaged, or your graphics driver cannot decode it. Try turning off hardware acceleration or use the MPV engine.' };
    case 'MEDIA_UNAVAILABLE':
      return { title: 'Movie file unavailable', detail: 'The file was moved, renamed, or is on a drive that is not connected. Choose it again.' };
    case 'MPV_NOT_FOUND':
      return { title: 'MPV is not installed', detail: 'Install mpv (for example: winget install mpv) or locate mpv.exe in Settings → Video. The built-in engine still works.' };
    case 'MPV_EXITED':
      return { title: 'The MPV player stopped', detail: 'Reload the movie. If it keeps happening, switch to the built-in engine.' };
    default:
      return { title: 'Playback failed', detail: 'Something went wrong while playing this file. Try choosing it again.' };
  }
}
