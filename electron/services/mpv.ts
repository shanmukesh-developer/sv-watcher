// MPV engine: drives a real mpv.exe process over its JSON IPC (named pipe on Windows).
// mpv renders into a native child window (--wid) that the main process keeps glued over the player area.
// Full codec coverage (HEVC/AV1/VP9, MKV, embedded ASS/SSA/PGS subs, multiple audio tracks), no transcoding.
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { connect, type Socket } from 'node:net';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';

export interface MpvTrack {
  id: number;
  type: 'video' | 'audio' | 'sub';
  title?: string;
  lang?: string;
  codec?: string;
  selected: boolean;
  external?: boolean;
  'demux-w'?: number;
  'demux-h'?: number;
  'demux-fps'?: number;
  'audio-channels'?: number;
}

export interface MpvSnapshot {
  timePos: number | null;
  duration: number | null;
  paused: boolean;
  speed: number;
  eof: boolean;
  tracks: MpvTrack[];
  hwdec: string | null;
  volume: number;
  mute: boolean;
  updatedAt: number;
}

export function findMpv(custom: string | undefined, resourcesPath: string, appRoot: string): Promise<string | null> {
  const candidates = [custom, join(resourcesPath, 'mpv', 'mpv.exe'), join(appRoot, 'resources', 'mpv', 'mpv.exe')].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return Promise.resolve(c);
  return new Promise((resolve) => {
    execFile('where', ['mpv'], { windowsHide: true, timeout: 3000 }, (err, stdout) => {
      if (err) return resolve(null);
      const first = stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s.toLowerCase().endsWith('.exe') || s.toLowerCase().endsWith('mpv'));
      resolve(first && existsSync(first) ? first : null);
    });
  });
}

export function mpvVersion(bin: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(bin, ['--version'], { windowsHide: true, timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      resolve(stdout.split(/\r?\n/)[0]?.trim() || null);
    });
  });
}

export class MpvController extends EventEmitter {
  private proc: ChildProcess | null = null;
  private sock: Socket | null = null;
  private buf = '';
  private reqId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  readonly snap: MpvSnapshot = { timePos: null, duration: null, paused: true, speed: 1, eof: false, tracks: [], hwdec: null, volume: 100, mute: false, updatedAt: Date.now() };

  constructor(private bin: string) {
    super();
  }

  get running() {
    return !!this.proc && !!this.sock;
  }

  async start(wid: string, opts: { hwdec: string }): Promise<void> {
    await this.stop();
    const pipe = `\\\\.\\pipe\\svw-mpv-${randomBytes(6).toString('hex')}`;
    const args = [
      `--wid=${wid}`,
      `--input-ipc-server=${pipe}`,
      '--idle=yes',
      '--force-window=yes',
      '--keep-open=yes',
      '--pause',
      '--no-osc',
      '--osd-level=0',
      '--no-input-default-bindings',
      '--input-vo-keyboard=no',
      '--input-cursor=no',
      '--cursor-autohide=no',
      '--no-terminal',
      `--hwdec=${opts.hwdec}`,
      '--vo=gpu-next',
      '--hr-seek=yes',
      '--audio-pitch-correction=yes',
      '--video-sync=audio',
      '--sub-auto=fuzzy',
      '--background-color=#000000',
      '--config=no',
    ];
    const proc = spawn(this.bin, args, { windowsHide: true, stdio: 'ignore' });
    this.proc = proc;
    proc.on('exit', (code) => {
      if (this.proc === proc) {
        this.proc = null;
        this.sock?.destroy();
        this.sock = null;
        this.emit('exit', code);
      }
    });
    // wait for the IPC pipe
    const deadline = Date.now() + 8_000;
    for (;;) {
      try {
        this.sock = await this.connectPipe(pipe);
        break;
      } catch (e) {
        if (Date.now() > deadline || !this.proc) throw new Error('mpv did not start (IPC pipe unavailable)');
        await new Promise((r) => setTimeout(r, 120));
      }
    }
    const props: [string, keyof MpvSnapshot][] = [
      ['time-pos', 'timePos'],
      ['duration', 'duration'],
      ['pause', 'paused'],
      ['speed', 'speed'],
      ['eof-reached', 'eof'],
      ['track-list', 'tracks'],
      ['hwdec-current', 'hwdec'],
      ['volume', 'volume'],
      ['mute', 'mute'],
    ];
    props.forEach(([name], i) => this.write({ command: ['observe_property', i + 1, name] }));
    this.propIndex = props;
  }

  private propIndex: [string, keyof MpvSnapshot][] = [];

  private connectPipe(path: string): Promise<Socket> {
    return new Promise((resolve, reject) => {
      const s = connect(path);
      s.once('connect', () => {
        s.setEncoding('utf8');
        s.on('data', (d: string) => this.onData(d));
        s.on('error', () => {});
        s.on('close', () => {
          if (this.sock === s) this.sock = null;
        });
        resolve(s);
      });
      s.once('error', reject);
    });
  }

  private onData(d: string) {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof msg.request_id === 'number' && this.pending.has(msg.request_id)) {
        const p = this.pending.get(msg.request_id)!;
        this.pending.delete(msg.request_id);
        if (msg.error === 'success') p.resolve(msg.data);
        else p.reject(new Error(String(msg.error)));
        continue;
      }
      if (msg.event === 'property-change') {
        const entry = this.propIndex.find(([n]) => n === msg.name);
        if (entry) {
          (this.snap as unknown as Record<string, unknown>)[entry[1]] = msg.data ?? null;
          this.snap.updatedAt = Date.now();
          if (entry[1] !== 'timePos') this.emit('change', { ...this.snap });
        }
      } else if (msg.event === 'file-loaded') {
        this.emit('loaded');
      } else if (msg.event === 'end-file' && msg.reason === 'error') {
        this.emit('error', String(msg.file_error ?? 'playback error'));
      }
    }
  }

  private write(obj: Record<string, unknown>) {
    this.sock?.write(JSON.stringify(obj) + '\n');
  }

  command(args: (string | number | boolean)[]): Promise<unknown> {
    if (!this.sock) return Promise.reject(new Error('mpv is not running'));
    const id = this.reqId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ command: args, request_id: id });
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('mpv command timeout'));
        }
      }, 5_000);
    });
  }

  setProp(name: string, value: string | number | boolean) {
    return this.command(['set_property', name, value]);
  }

  /** Current position in ms, extrapolated from the last property update. */
  positionMs(): number | null {
    if (this.snap.timePos === null) return null;
    let p = this.snap.timePos * 1000;
    if (!this.snap.paused && !this.snap.eof) p += (Date.now() - this.snap.updatedAt) * this.snap.speed;
    return p;
  }

  async stop() {
    const proc = this.proc;
    this.proc = null;
    if (this.sock) {
      try {
        this.write({ command: ['quit'] });
      } catch {
        /* ignore */
      }
      this.sock.destroy();
      this.sock = null;
    }
    if (proc && proc.exitCode === null) {
      setTimeout(() => {
        if (proc.exitCode === null) proc.kill();
      }, 800);
    }
    for (const p of this.pending.values()) p.reject(new Error('mpv stopped'));
    this.pending.clear();
  }
}
