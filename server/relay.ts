// SV Watcher online relay: hosts many rooms for friends on different networks.
// Each room is the same RoomServer the desktop app runs on the LAN, so sync, chat and voice signalling behave
// identically. Only small control messages pass through here: movie files never leave anyone's laptop.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { WebSocketServer } from 'ws';
import { RoomServer } from '../electron/services/roomServer';
import { DEFAULT_MAX_PARTICIPANTS, PROTOCOL_VERSION, isValidRoomCode, normalizeRoomCode } from '../shared/protocol';

export interface RelayOptions {
  port: number;
  /** close a room when nobody has been connected for this long */
  idleRoomMs?: number;
  maxRooms?: number;
  /** room creations allowed per IP per window */
  createsPerWindow?: number;
  createWindowMs?: number;
  now?: () => number;
}

export interface Relay {
  server: Server;
  port: number;
  rooms: Map<string, RoomServer>;
  close(): Promise<void>;
}

const MAX_BODY = 4 * 1024;

export async function startRelay(opts: RelayOptions): Promise<Relay> {
  const now = opts.now ?? Date.now;
  const idleRoomMs = opts.idleRoomMs ?? 10 * 60_000;
  const maxRooms = opts.maxRooms ?? 300;
  const createsPerWindow = opts.createsPerWindow ?? 12;
  const createWindowMs = opts.createWindowMs ?? 10 * 60_000;
  const rooms = new Map<string, RoomServer>();
  const creates = new Map<string, number[]>();
  const startedAt = now();

  const ipOf = (req: IncomingMessage) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? '').split(',')[0].trim();

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'access-control-allow-origin': '*',
    });
    res.end(JSON.stringify(body));
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(new Error('too large'));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const allowCreate = (ip: string) => {
    const t = now();
    const list = (creates.get(ip) ?? []).filter((x) => t - x < createWindowMs);
    if (list.length >= createsPerWindow) {
      creates.set(ip, list);
      return false;
    }
    list.push(t);
    creates.set(ip, list);
    return true;
  };

  async function createRoom(req: IncomingMessage, res: ServerResponse) {
    if (rooms.size >= maxRooms) return json(res, 503, { error: 'BUSY', message: 'The online server is full right now. Try again in a few minutes.' });
    if (!allowCreate(ipOf(req))) return json(res, 429, { error: 'RATE_LIMITED', message: 'Too many rooms created from your network. Wait a few minutes.' });
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(await readBody(req)) as Record<string, unknown>;
      if (!o || typeof o !== 'object') throw new Error('bad');
    } catch {
      return json(res, 400, { error: 'BAD_REQUEST', message: 'Malformed request.' });
    }
    if (o.v !== PROTOCOL_VERSION) return json(res, 409, { error: 'VERSION_MISMATCH', message: 'Please update SV Watcher to use online rooms.' });
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    const max = Number(o.maxParticipants);
    let room: RoomServer;
    // codes are random; regenerate on the rare collision with a live room
    for (let i = 0; ; i++) {
      room = new RoomServer({
        name: str(o.name, 64),
        hostName: str(o.hostName, 32),
        password: typeof o.password === 'string' && o.password ? o.password.slice(0, 64) : undefined,
        maxParticipants: Number.isFinite(max) ? Math.min(16, Math.max(2, Math.floor(max))) : DEFAULT_MAX_PARTICIPANTS,
        voiceAllowed: o.voiceAllowed !== false,
        guestControl: o.guestControl === true,
        port: 0,
        now,
      });
      if (!rooms.has(room.room.code) || i > 20) break;
    }
    const code = room.room.code;
    rooms.set(code, room);
    room.onStopped = () => {
      if (rooms.get(code) === room) rooms.delete(code);
    };
    room.startTimers();
    json(res, 201, { room: room.room, hostKey: room.hostKey });
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://relay');
    const path = url.pathname;
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST', 'access-control-allow-headers': 'content-type' });
      res.end();
      return;
    }
    if (req.method === 'GET' && (path === '/' || path === '/healthz')) {
      return json(res, 200, { app: 'sv-watcher-relay', v: PROTOCOL_VERSION, rooms: rooms.size, uptimeS: Math.round((now() - startedAt) / 1000) });
    }
    if (req.method === 'POST' && path === '/api/rooms') {
      void createRoom(req, res).catch(() => json(res, 500, { error: 'ERROR', message: 'Could not create the room.' }));
      return;
    }
    const m = /^\/api\/rooms\/([A-Za-z0-9-]{4,12})$/.exec(path);
    if (req.method === 'GET' && m) {
      const room = rooms.get(normalizeRoomCode(m[1]));
      if (!room || room.isStopped) return json(res, 404, { error: 'NOT_FOUND', message: 'No online room with that code.' });
      const r = room.room;
      return json(res, 200, { code: r.code, name: r.name, hostName: r.hostName, locked: r.locked, participants: room.participantCount, max: r.maxParticipants, v: PROTOCOL_VERSION });
    }
    json(res, 404, { error: 'NOT_FOUND' });
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    const m = /^\/room\/([A-Za-z0-9-]{4,12})$/.exec(new URL(req.url ?? '/', 'http://relay').pathname);
    const code = m ? normalizeRoomCode(m[1]) : '';
    const room = isValidRoomCode(code) ? rooms.get(code) : undefined;
    if (!room || room.isStopped) {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => room.attach(ws));
  });

  // close rooms nobody has been in for a while, and forget old rate-limit entries
  const sweeper = setInterval(() => {
    const t = now();
    for (const room of [...rooms.values()]) {
      if (room.participantCount === 0 && t - room.lastActiveAt > idleRoomMs) void room.stop('The room closed after being empty for a while.');
    }
    for (const [ip, list] of creates) if (!list.some((x) => t - x < createWindowMs)) creates.delete(ip);
  }, 30_000);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '0.0.0.0', () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;

  return {
    server,
    port,
    rooms,
    async close() {
      clearInterval(sweeper);
      await Promise.all([...rooms.values()].map((r) => r.stop('The online server is restarting. Please create the room again.')));
      wss.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

// run directly: node dist/relay.cjs
const isMain = typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module;
if (isMain) {
  const port = Number(process.env.PORT) || 10000;
  void startRelay({ port }).then((r) => {
    console.log(`SV Watcher relay listening on :${r.port}`);
    const shutdown = () => void r.close().then(() => process.exit(0));
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  });
}
