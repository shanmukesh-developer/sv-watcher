import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { RoomServer } from '../../electron/services/roomServer';
import { probeHost } from '../../electron/services/netDiag';
import { PROTOCOL_VERSION, type ServerMsg, type ClientMsg } from '../../shared/protocol';

let servers: RoomServer[] = [];
afterEach(async () => {
  await Promise.all(servers.map((s) => s.stop()));
  servers = [];
});

async function makeServer(opts: Partial<ConstructorParameters<typeof RoomServer>[0]> = {}) {
  const s = new RoomServer({ name: 'Test room', hostName: 'Host', maxParticipants: 8, voiceAllowed: true, port: 48700 + Math.floor(Math.random() * 500), ...opts });
  await s.start();
  servers.push(s);
  return s;
}

class TestClient {
  ws: WebSocket;
  msgs: ServerMsg[] = [];
  private waiters: { pred: (m: ServerMsg) => boolean; res: (m: ServerMsg) => void }[] = [];
  closed: Promise<number>;
  constructor(port: number) {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}`);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerMsg;
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => (w.pred(m) ? (w.res(m), false) : true));
    });
    this.closed = new Promise((r) => this.ws.on('close', (code) => r(code)));
  }
  open() {
    return new Promise<void>((r) => this.ws.once('open', () => r()));
  }
  send(m: ClientMsg | Record<string, unknown>) {
    this.ws.send(JSON.stringify(m));
  }
  wait<T extends ServerMsg['t']>(t: T, pred: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true, timeout = 3000): Promise<Extract<ServerMsg, { t: T }>> {
    const hit = this.msgs.find((m) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>));
    if (hit) {
      this.msgs.splice(this.msgs.indexOf(hit), 1);
      return Promise.resolve(hit as Extract<ServerMsg, { t: T }>);
    }
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error(`timeout waiting for ${t}`)), timeout);
      this.waiters.push({
        pred: (m) => m.t === t && pred(m as Extract<ServerMsg, { t: T }>),
        res: (m) => {
          clearTimeout(timer);
          this.msgs.splice(this.msgs.indexOf(m), 1);
          res(m as Extract<ServerMsg, { t: T }>);
        },
      });
    });
  }
  close() {
    this.ws.close();
  }
}

async function join(s: RoomServer, name: string, extra: Record<string, unknown> = {}) {
  const c = new TestClient(s.port);
  await c.open();
  c.send({ t: 'hello', v: PROTOCOL_VERSION, name, avatar: name[0], ...extra });
  return c;
}

describe('RoomServer', () => {
  it('host and guest join; guest sees both participants and the room info', async () => {
    const s = await makeServer();
    const host = await join(s, 'Asha', { hostKey: s.hostKey });
    const hw = await host.wait('welcome');
    expect(hw.participants[0].isHost).toBe(true);
    const guest = await join(s, 'Ravi');
    const gw = await guest.wait('welcome');
    expect(gw.room.code).toBe(s.room.code);
    expect(gw.participants.map((p) => p.name).sort()).toEqual(['Asha', 'Ravi']);
    expect(gw.participants.find((p) => p.name === 'Ravi')!.isHost).toBe(false);
    host.close();
    guest.close();
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const s = await makeServer({ password: 'popcorn' });
    const bad = await join(s, 'Eve', { password: 'nope' });
    const err = await bad.wait('error');
    expect(err.code).toBe('WRONG_PASSWORD');
    expect(await bad.closed).toBe(4003);
    const good = await join(s, 'Ravi', { password: 'popcorn' });
    await good.wait('welcome');
    good.close();
  });

  it('enforces the room size limit', async () => {
    const s = await makeServer({ maxParticipants: 2 });
    const a = await join(s, 'A');
    await a.wait('welcome');
    const b = await join(s, 'B');
    await b.wait('welcome');
    const c = await join(s, 'C');
    expect((await c.wait('error')).code).toBe('ROOM_FULL');
    a.close();
    b.close();
  });

  it('refuses a different protocol version', async () => {
    const s = await makeServer();
    const c = new TestClient(s.port);
    await c.open();
    c.send({ t: 'hello', v: 999, name: 'Old', avatar: 'O' });
    expect((await c.wait('error')).code).toBe('VERSION_MISMATCH');
  });

  it('only the host controls playback (unless guest control is on) and PLAY is scheduled in the future', async () => {
    const s = await makeServer();
    const host = await join(s, 'Host', { hostKey: s.hostKey });
    await host.wait('welcome');
    const guest = await join(s, 'Guest');
    await guest.wait('welcome');

    guest.send({ t: 'control', cmd: 'PLAY', positionMs: 0 });
    expect((await guest.wait('error')).code).toBe('NOT_ALLOWED');

    const before = Date.now();
    host.send({ t: 'control', cmd: 'PLAY', positionMs: 15_000 });
    const st = await guest.wait('state', (m) => m.state.version === 1);
    expect(st.state.playing).toBe(true);
    expect(st.state.anchorPositionMs).toBe(15_000);
    expect(st.state.anchorServerMs).toBeGreaterThanOrEqual(before + 300); // lead time for scheduled start
    expect(['PLAY', 'RESUME']).toContain(st.state.lastCommand);

    host.send({ t: 'control', cmd: 'PAUSE', positionMs: 0 });
    const paused = await guest.wait('state', (m) => m.state.version === 2);
    expect(paused.state.playing).toBe(false);
    expect(paused.state.anchorPositionMs).toBe(15_000); // paused before the scheduled start: stays at the target

    host.send({ t: 'control', cmd: 'SEEK', positionMs: 3_600_000 });
    const seek = await guest.wait('state', (m) => m.state.version === 3);
    expect(seek.state.anchorPositionMs).toBe(3_600_000);
    expect(seek.state.lastCommand).toBe('SEEK');

    host.send({ t: 'control', cmd: 'SPEED_CHANGE', positionMs: 0, rate: 1.5 });
    const speed = await guest.wait('state', (m) => m.state.version === 4);
    expect(speed.state.rate).toBe(1.5);

    host.send({ t: 'room_settings', guestControl: true });
    await guest.wait('room', (m) => m.room.guestControl);
    guest.send({ t: 'control', cmd: 'PAUSE', positionMs: 0 });
    await host.wait('state', (m) => m.state.version === 5 && m.state.issuedBy !== '');
    host.close();
    guest.close();
  });

  it('broadcasts sanitized chat, rate-limits floods, and relays reactions', async () => {
    const s = await makeServer();
    const a = await join(s, 'A');
    await a.wait('welcome');
    const b = await join(s, 'B');
    await b.wait('welcome');
    a.send({ t: 'chat', text: '  hello\u0000‮ <script>  jump to 1:25:30 ' });
    const m = await b.wait('chat', (x) => x.message.kind === 'user');
    expect(m.message.text).toBe('hello <script> jump to 1:25:30');
    expect(m.message.fromName).toBe('A');

    for (let i = 0; i < 12; i++) a.send({ t: 'chat', text: `spam ${i}` });
    const err = await a.wait('error', (e) => e.code === 'RATE_LIMITED');
    expect(err.fatal).toBe(false);

    a.send({ t: 'reaction', emoji: '🔥' });
    expect((await b.wait('reaction')).emoji).toBe('🔥');
    a.send({ t: 'reaction', emoji: '<img>' }); // not in the allow-list
    expect((await a.wait('error', (e) => e.code === 'BAD_REQUEST')).code).toBe('BAD_REQUEST');
    a.close();
    b.close();
  });

  it('relays WebRTC signaling only to the addressed peer', async () => {
    const s = await makeServer();
    const a = await join(s, 'A');
    const aw = await a.wait('welcome');
    const b = await join(s, 'B');
    const bw = await b.wait('welcome');
    const c = await join(s, 'C');
    await c.wait('welcome');
    a.send({ t: 'signal', to: bw.you, data: { kind: 'description', description: { type: 'offer', sdp: 'v=0 test' } } });
    const sig = await b.wait('signal');
    expect(sig.from).toBe(aw.you);
    expect(sig.data.kind).toBe('description');
    await new Promise((r) => setTimeout(r, 150));
    expect(c.msgs.some((x) => x.t === 'signal')).toBe(false);
    a.close();
    b.close();
    c.close();
  });

  it('computes movie compatibility against the host reference', async () => {
    const s = await makeServer();
    const host = await join(s, 'H', { hostKey: s.hostKey });
    await host.wait('welcome');
    const g = await join(s, 'G');
    const gw = await g.wait('welcome');
    const ref = { fingerprint: 'abc', fileName: 'Movie.mkv', fileSize: 1000, durationMs: 7_200_000 };
    host.send({ t: 'media', media: ref });
    g.send({ t: 'media', media: { ...ref, fileName: 'renamed.mkv' } });
    let p = await g.wait('participants', (m) => m.participants.find((x) => x.id === gw.you)?.compat === 'matched');
    expect(p.reference?.fingerprint).toBe('abc');
    g.send({ t: 'media', media: { ...ref, fingerprint: 'zzz', fileSize: 999, durationMs: 7_200_900 } });
    p = await g.wait('participants', (m) => m.participants.find((x) => x.id === gw.you)?.compat === 'potential_mismatch');
    g.send({ t: 'media', media: { ...ref, fingerprint: 'yyy', durationMs: 6_900_000 } });
    p = await g.wait('participants', (m) => m.participants.find((x) => x.id === gw.you)?.compat === 'incompatible');
    expect(p).toBeTruthy();
    host.close();
    g.close();
  });

  it('lets a dropped client resume its identity with the resume token', async () => {
    const s = await makeServer();
    const a = await join(s, 'A');
    const w1 = await a.wait('welcome');
    a.ws.terminate();
    await new Promise((r) => setTimeout(r, 100));
    const a2 = await join(s, 'A', { resumeToken: w1.resumeToken });
    const w2 = await a2.wait('welcome');
    expect(w2.you).toBe(w1.you);
    expect(w2.participants.filter((p) => p.connected).length).toBe(1);
    a2.close();
  });

  it('answers clock pings with server timestamps', async () => {
    const s = await makeServer();
    const a = await join(s, 'A');
    await a.wait('welcome');
    const c0 = Date.now();
    a.send({ t: 'ping', id: 1, c0 });
    const p = await a.wait('pong');
    expect(p.c0).toBe(c0);
    expect(p.s2).toBeGreaterThanOrEqual(p.s1);
  });

  it('host can remove a guest, and ending the room notifies everyone', async () => {
    const s = await makeServer();
    const h = await join(s, 'H', { hostKey: s.hostKey });
    await h.wait('welcome');
    const g = await join(s, 'G');
    const gw = await g.wait('welcome');
    const g2 = await join(s, 'G2');
    await g2.wait('welcome');
    h.send({ t: 'kick', id: gw.you });
    await g.wait('kicked');
    h.send({ t: 'end' });
    const ended = await g2.wait('ended');
    expect(ended.reason).toMatch(/ended/);
  });

  it('probe endpoint identifies an SV Watcher room; a closed port is reported as refused', async () => {
    const s = await makeServer();
    const ok = await probeHost('127.0.0.1', s.port);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.code).toBe(s.room.code);
    const bad = await probeHost('127.0.0.1', 1, 1500);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.kind).toBe('refused');
  });
});
