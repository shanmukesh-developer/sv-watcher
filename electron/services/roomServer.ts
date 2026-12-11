// LAN room server. Runs inside the host's Electron main process (no Electron imports, so it is testable in Node).
import { randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import {
  PROTOCOL_VERSION,
  MAX_CHAT_LENGTH,
  MAX_NAME_LENGTH,
  HARD_MAX_PARTICIPANTS,
  compareMedia,
  makeRoomCode,
  parseClientMsg,
  sanitizeText,
  type ChatMessage,
  type ClientMsg,
  type CommandType,
  type ErrorCode,
  type MediaInfo,
  type Participant,
  type PlaybackState,
  type RoomInfo,
  type ServerMsg,
} from '../../shared/protocol';
import { expectedPositionMs } from '../../shared/sync';

export interface RoomServerOptions {
  name: string;
  hostName: string;
  password?: string;
  maxParticipants: number;
  voiceAllowed: boolean;
  guestControl?: boolean;
  port: number;
  /** how long a disconnected participant can come back with its resume token */
  resumeGraceMs?: number;
  now?: () => number;
}

interface Client {
  id: string;
  ws: WebSocket | null;
  token: string;
  participant: Participant;
  buckets: Record<string, { tokens: number; last: number }>;
  goneAt: number | null;
}

const BUCKETS: Record<string, { cap: number; perSec: number }> = {
  any: { cap: 120, perSec: 60 },
  chat: { cap: 5, perSec: 1 },
  reaction: { cap: 8, perSec: 2 },
  control: { cap: 10, perSec: 4 },
};

const sha = (s: string) => createHash('sha256').update(s).digest();

export class RoomServer {
  readonly room: RoomInfo;
  readonly hostKey = randomBytes(24).toString('hex');
  port = 0;
  private http: HttpServer | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, Client>();
  private passwordHash: Buffer | null;
  private state: PlaybackState;
  private chat: ChatMessage[] = [];
  private reference: MediaInfo | null = null;
  private timers: NodeJS.Timeout[] = [];
  private now: () => number;
  private participantsDirty = false;
  onChange?: (info: { participants: number }) => void;
  /** called once after the room has stopped (host ended it, or stop() was called) */
  onStopped?: () => void;
  private stopped = false;
  /** last time anyone was connected (used by the online relay to close idle rooms) */
  lastActiveAt: number;

  constructor(private opts: RoomServerOptions) {
    this.now = opts.now ?? Date.now;
    this.passwordHash = opts.password ? sha(opts.password) : null;
    this.room = {
      id: randomBytes(8).toString('hex'),
      code: makeRoomCode((n) => randomInt(n)),
      name: sanitizeText(opts.name, 48) || 'Movie night',
      hostName: sanitizeText(opts.hostName, MAX_NAME_LENGTH) || 'Host',
      locked: !!opts.password,
      maxParticipants: Math.min(HARD_MAX_PARTICIPANTS, Math.max(2, Math.floor(opts.maxParticipants))),
      voiceAllowed: opts.voiceAllowed,
      guestControl: !!opts.guestControl,
      createdAt: this.now(),
    };
    this.state = { version: 0, seq: 0, playing: false, rate: 1, anchorServerMs: this.now(), anchorPositionMs: 0, lastCommand: 'INIT', issuedBy: 'server' };
    this.lastActiveAt = this.now();
  }

  get participantCount(): number {
    return [...this.clients.values()].filter((c) => c.participant.connected).length;
  }

  /** Bind to the requested port, or the next free one. */
  async start(): Promise<number> {
    let lastErr: unknown;
    for (let p = this.opts.port; p < this.opts.port + 20; p++) {
      try {
        await this.listen(p);
        this.port = p;
        break;
      } catch (e) {
        lastErr = e;
      }
    }
    if (!this.port) throw lastErr ?? new Error('No free port');
    this.startTimers();
    return this.port;
  }

  /** Periodic state, participant flush and reaping. start() calls this; the online relay calls it directly. */
  startTimers() {
    if (this.timers.length) return;
    this.timers.push(setInterval(() => this.broadcastState(), 2_000)); // PERIODIC_STATE
    this.timers.push(setInterval(() => this.flushParticipants(), 1_000));
    this.timers.push(setInterval(() => this.reapGone(), 5_000));
  }

  /** Hand over an already-upgraded WebSocket (used by the online relay, which owns the HTTP server). */
  attach(ws: WebSocket) {
    this.onConnection(ws);
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const http = createServer((req, res) => {
        // tiny probe endpoint used by Network diagnostics: proves TCP reachability without joining
        if (req.url === '/svw-probe') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ app: 'sv-watcher', v: PROTOCOL_VERSION, code: this.room.code, name: this.room.name }));
          return;
        }
        res.writeHead(404).end();
      });
      const onErr = (e: Error) => {
        http.close();
        reject(e);
      };
      http.once('error', onErr);
      http.listen(port, '0.0.0.0', () => {
        http.off('error', onErr);
        const wss = new WebSocketServer({ server: http, maxPayload: 256 * 1024 });
        wss.on('connection', (ws) => this.onConnection(ws));
        this.http = http;
        this.wss = wss;
        resolve();
      });
    });
  }

  async stop(reason = 'The host ended the room.'): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.timers.forEach(clearInterval);
    this.timers = [];
    for (const c of this.clients.values()) {
      if (c.ws) {
        this.send(c.ws, { t: 'ended', reason });
        c.ws.close(1000, 'ended');
      }
    }
    this.clients.clear();
    await new Promise<void>((r) => (this.wss ? this.wss.close(() => r()) : r()));
    await new Promise<void>((r) => (this.http ? this.http.close(() => r()) : r()));
    this.wss = null;
    this.http = null;
    this.onStopped?.();
  }

  // ---------------------------------------------------------------- connections
  private onConnection(ws: WebSocket) {
    let client: Client | null = null;
    const helloTimer = setTimeout(() => {
      if (!client) ws.close(4000, 'hello timeout');
    }, 10_000);

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      const msg = parseClientMsg(data.toString());
      if (!msg) {
        this.sendError(ws, 'BAD_REQUEST', 'Malformed message', false);
        return;
      }
      if (!client) {
        if (msg.t === 'ping') return this.handlePing(ws, msg);
        if (msg.t !== 'hello') return this.sendError(ws, 'BAD_REQUEST', 'Say hello first', true);
        client = this.handleHello(ws, msg);
        if (client) clearTimeout(helloTimer);
        return;
      }
      if (!this.take(client, 'any')) return;
      this.handle(client, msg);
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      if (client && client.ws === ws) {
        client.ws = null;
        client.goneAt = this.now();
        client.participant.connected = false;
        client.participant.voice = { enabled: false, muted: true };
        this.systemMessage(`${client.participant.name} left`);
        this.broadcastParticipants();
      }
    });
    ws.on('error', () => {});
  }

  private handleHello(ws: WebSocket, msg: Extract<ClientMsg, { t: 'hello' }>): Client | null {
    if (msg.v !== PROTOCOL_VERSION) {
      this.sendError(ws, 'VERSION_MISMATCH', 'This room runs a different SV Watcher version. Please update both apps.', true);
      return null;
    }
    const isHost = !!msg.hostKey && safeEq(msg.hostKey, this.hostKey);

    // resume an earlier session (reconnect after Wi-Fi drop)
    if (msg.resumeToken) {
      const prev = [...this.clients.values()].find((c) => safeEq(c.token, msg.resumeToken!));
      if (prev) {
        if (prev.ws && prev.ws !== ws) prev.ws.close(4001, 'replaced');
        prev.ws = ws;
        prev.goneAt = null;
        prev.participant.connected = true;
        this.welcome(prev);
        this.systemMessage(`${prev.participant.name} reconnected`);
        this.broadcastParticipants();
        return prev;
      }
    }

    if (!isHost && this.passwordHash) {
      const ok = msg.password !== undefined && timingSafeEqual(sha(msg.password), this.passwordHash);
      if (!ok) {
        this.sendError(ws, 'WRONG_PASSWORD', 'That room password is not correct.', true);
        return null;
      }
    }
    if (!isHost && this.participantCount >= this.room.maxParticipants) {
      this.sendError(ws, 'ROOM_FULL', `This room is full (${this.room.maxParticipants} people).`, true);
      return null;
    }

    const id = randomBytes(6).toString('hex');
    const name = sanitizeText(msg.name, MAX_NAME_LENGTH) || 'Guest';
    const client: Client = {
      id,
      ws,
      token: randomBytes(24).toString('hex'),
      goneAt: null,
      buckets: {},
      participant: {
        id,
        name,
        avatar: sanitizeText(msg.avatar, 8) || name.slice(0, 1).toUpperCase(),
        isHost,
        connected: true,
        voice: { enabled: false, muted: true },
        media: null,
        compat: 'no_media',
        sync: { driftMs: null, rttMs: null },
      },
    };
    if (isHost) for (const c of this.clients.values()) c.participant.isHost = false;
    this.clients.set(id, client);
    this.welcome(client);
    this.systemMessage(`${name} joined`);
    this.broadcastParticipants();
    return client;
  }

  private welcome(c: Client) {
    this.send(c.ws!, {
      t: 'welcome',
      you: c.id,
      resumeToken: c.token,
      room: this.room,
      participants: this.participantList(),
      state: this.state,
      chat: this.chat.slice(-100),
      reference: this.reference,
      serverMs: this.now(),
    });
  }

  private handlePing(ws: WebSocket, msg: Extract<ClientMsg, { t: 'ping' }>) {
    const s1 = this.now();
    this.send(ws, { t: 'pong', id: msg.id, c0: msg.c0, s1, s2: this.now() });
  }

  private handle(c: Client, msg: ClientMsg) {
    const p = c.participant;
    switch (msg.t) {
      case 'ping':
        return this.handlePing(c.ws!, msg);
      case 'control': {
        if (!p.isHost && !this.room.guestControl) return this.sendError(c.ws!, 'NOT_ALLOWED', 'Only the host controls playback in this room.', false);
        if (!this.take(c, 'control')) return this.sendError(c.ws!, 'RATE_LIMITED', 'Slow down a little.', false);
        return this.applyControl(msg.cmd, msg.positionMs, msg.rate, p.id);
      }
      case 'seek_request': {
        const host = [...this.clients.values()].find((x) => x.participant.isHost && x.ws);
        if (host) this.send(host.ws!, { t: 'seek_request', from: p.id, fromName: p.name, positionMs: msg.positionMs });
        return;
      }
      case 'report':
        p.sync = { driftMs: msg.driftMs === null ? null : Math.round(msg.driftMs), rttMs: msg.rttMs === null ? null : Math.round(msg.rttMs) };
        this.participantsDirty = true;
        return;
      case 'media':
        p.media = msg.media;
        if (p.isHost) this.reference = msg.media;
        this.recomputeCompat();
        this.broadcastParticipants();
        return;
      case 'chat': {
        if (!this.take(c, 'chat')) return this.sendError(c.ws!, 'RATE_LIMITED', 'You are sending messages too fast.', false);
        const text = sanitizeText(msg.text, MAX_CHAT_LENGTH);
        if (!text) return;
        this.pushChat({ id: randomBytes(6).toString('hex'), kind: 'user', from: p.id, fromName: p.name, avatar: p.avatar, text, at: this.now() });
        return;
      }
      case 'reaction':
        if (!this.take(c, 'reaction')) return;
        return this.broadcast({ t: 'reaction', from: p.id, emoji: msg.emoji });
      case 'voice':
        p.voice = { enabled: this.room.voiceAllowed && msg.enabled, muted: msg.muted };
        return this.broadcastParticipants();
      case 'signal': {
        const target = this.clients.get(msg.to);
        if (target?.ws && target.id !== c.id) this.send(target.ws, { t: 'signal', from: c.id, data: msg.data });
        return;
      }
      case 'room_settings':
        if (!p.isHost) return;
        if (msg.guestControl !== undefined) this.room.guestControl = msg.guestControl;
        return this.broadcast({ t: 'room', room: this.room });
      case 'kick': {
        if (!p.isHost) return;
        const target = this.clients.get(msg.id);
        if (!target || target.participant.isHost) return;
        if (target.ws) {
          this.send(target.ws, { t: 'kicked' });
          target.ws.close(4002, 'kicked');
        }
        this.clients.delete(target.id);
        this.systemMessage(`${target.participant.name} was removed by the host`);
        return this.broadcastParticipants();
      }
      case 'end':
        if (p.isHost) void this.stop();
        return;
      case 'hello':
        return;
    }
  }

  /** Lead time so every client receives a command before it is due. */
  private leadMs(): number {
    const rtts = [...this.clients.values()].map((c) => c.participant.sync.rttMs ?? 0);
    const worst = Math.max(0, ...rtts);
    return Math.min(1_000, Math.max(300, 150 + worst * 2));
  }

  applyControl(cmd: 'PLAY' | 'PAUSE' | 'SEEK' | 'SPEED_CHANGE', positionMs: number, rate: number | undefined, by: string) {
    const now = this.now();
    const cur = expectedPositionMs(this.state, now, this.reference?.durationMs);
    const s = this.state;
    let next: Omit<PlaybackState, 'version' | 'seq'>;
    let type: CommandType = cmd;
    switch (cmd) {
      case 'PLAY':
        type = s.anchorPositionMs > 0 || cur > 0 ? 'RESUME' : 'PLAY';
        next = { playing: true, rate: s.rate, anchorServerMs: now + this.leadMs(), anchorPositionMs: positionMs, lastCommand: type, issuedBy: by };
        break;
      case 'PAUSE':
        // pause where the shared timeline is, so nobody jumps
        next = { playing: false, rate: s.rate, anchorServerMs: now, anchorPositionMs: s.playing ? cur : s.anchorPositionMs, lastCommand: 'PAUSE', issuedBy: by };
        break;
      case 'SEEK':
        next = { playing: s.playing, rate: s.rate, anchorServerMs: s.playing ? now + this.leadMs() : now, anchorPositionMs: positionMs, lastCommand: 'SEEK', issuedBy: by };
        break;
      case 'SPEED_CHANGE':
        next = { playing: s.playing, rate: rate ?? 1, anchorServerMs: now, anchorPositionMs: cur, lastCommand: 'SPEED_CHANGE', issuedBy: by };
        break;
    }
    if (this.reference?.durationMs) next.anchorPositionMs = Math.min(next.anchorPositionMs, this.reference.durationMs);
    this.state = { ...next, version: s.version + 1, seq: s.seq + 1 };
    this.broadcastState();
  }

  getState(): PlaybackState {
    return this.state;
  }

  // ---------------------------------------------------------------- helpers
  private recomputeCompat() {
    for (const c of this.clients.values()) {
      c.participant.compat = c.participant.isHost ? (c.participant.media ? 'reference' : 'no_media') : compareMedia(this.reference, c.participant.media);
    }
  }

  private participantList(): Participant[] {
    return [...this.clients.values()].map((c) => c.participant);
  }

  private pushChat(m: ChatMessage) {
    this.chat.push(m);
    if (this.chat.length > 200) this.chat.shift();
    this.broadcast({ t: 'chat', message: m });
  }

  private systemMessage(text: string) {
    this.pushChat({ id: randomBytes(6).toString('hex'), kind: 'system', from: null, fromName: 'SV Watcher', avatar: '', text, at: this.now() });
  }

  private broadcastState() {
    this.state = { ...this.state, seq: this.state.seq + 1 };
    this.broadcast({ t: 'state', state: this.state, serverMs: this.now() });
  }

  private broadcastParticipants() {
    this.participantsDirty = false;
    this.broadcast({ t: 'participants', participants: this.participantList(), reference: this.reference });
    this.onChange?.({ participants: this.participantCount });
  }
  private flushParticipants() {
    if (this.participantCount > 0) this.lastActiveAt = this.now();
    if (this.participantsDirty) this.broadcastParticipants();
  }

  private reapGone() {
    const grace = this.opts.resumeGraceMs ?? 90_000;
    let changed = false;
    for (const c of this.clients.values()) {
      if (c.goneAt && this.now() - c.goneAt > grace) {
        this.clients.delete(c.id);
        changed = true;
      }
    }
    if (changed) this.broadcastParticipants();
  }

  private take(c: Client, kind: keyof typeof BUCKETS): boolean {
    const cfg = BUCKETS[kind];
    const now = this.now();
    const b = (c.buckets[kind] ??= { tokens: cfg.cap, last: now });
    b.tokens = Math.min(cfg.cap, b.tokens + ((now - b.last) / 1000) * cfg.perSec);
    b.last = now;
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  private broadcast(msg: ServerMsg) {
    const raw = JSON.stringify(msg);
    for (const c of this.clients.values()) if (c.ws && c.ws.readyState === WebSocket.OPEN) c.ws.send(raw);
  }
  private send(ws: WebSocket, msg: ServerMsg) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }
  private sendError(ws: WebSocket, code: ErrorCode, message: string, fatal: boolean) {
    this.send(ws, { t: 'error', code, message, fatal });
    if (fatal) setTimeout(() => ws.close(4003, code), 50);
  }
}

function safeEq(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
