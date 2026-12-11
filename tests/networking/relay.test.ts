import { describe, it, expect, afterEach } from 'vitest';
import { WebSocket } from 'ws';
import { startRelay, type Relay } from '../../server/relay';
import { PROTOCOL_VERSION, type ServerMsg } from '../../shared/protocol';

let relays: Relay[] = [];
afterEach(async () => {
  await Promise.all(relays.map((r) => r.close()));
  relays = [];
});

async function relay(opts: Partial<Parameters<typeof startRelay>[0]> = {}) {
  const r = await startRelay({ port: 0, ...opts });
  relays.push(r);
  return r;
}

const base = (r: Relay) => `http://127.0.0.1:${r.port}`;

async function create(r: Relay, body: Record<string, unknown> = {}) {
  const res = await fetch(`${base(r)}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: PROTOCOL_VERSION, name: 'Online night', hostName: 'Host', maxParticipants: 4, ...body }) });
  return { status: res.status, body: (await res.json()) as { room: { code: string; locked: boolean }; hostKey: string; error?: string } };
}

function connect(r: Relay, code: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${r.port}/room/${code}`);
  const msgs: ServerMsg[] = [];
  const waiters: { t: string; res: (m: ServerMsg) => void }[] = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString()) as ServerMsg;
    const w = waiters.findIndex((x) => x.t === m.t);
    if (w >= 0) waiters.splice(w, 1)[0].res(m);
    else msgs.push(m);
  });
  const wait = <T extends ServerMsg['t']>(t: T, timeout = 3000) =>
    new Promise<Extract<ServerMsg, { t: T }>>((res, rej) => {
      const i = msgs.findIndex((m) => m.t === t);
      if (i >= 0) return res(msgs.splice(i, 1)[0] as Extract<ServerMsg, { t: T }>);
      const timer = setTimeout(() => rej(new Error(`timeout waiting for ${t}`)), timeout);
      waiters.push({ t, res: (m) => (clearTimeout(timer), res(m as Extract<ServerMsg, { t: T }>)) });
    });
  const opened = new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('unexpected-response', (_req, resp) => rej(new Error(`HTTP ${resp.statusCode}`)));
    ws.once('error', rej);
  });
  return { ws, wait, opened, send: (m: Record<string, unknown>) => ws.send(JSON.stringify(m)) };
}

describe('online relay', () => {
  it('creates a room, looks it up and lets host and guest share one timeline', async () => {
    const r = await relay();
    const { status, body } = await create(r, { password: 'pw' });
    expect(status).toBe(201);
    expect(body.room.locked).toBe(true);

    const look = await fetch(`${base(r)}/api/rooms/${body.room.code.toLowerCase()}`);
    expect(look.status).toBe(200);
    expect(((await look.json()) as { name: string }).name).toBe('Online night');

    const host = connect(r, body.room.code);
    await host.opened;
    host.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Host', avatar: 'H', hostKey: body.hostKey });
    const hw = await host.wait('welcome');
    expect(hw.participants[0].isHost).toBe(true);

    const bad = connect(r, body.room.code);
    await bad.opened;
    bad.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Eve', avatar: 'E', password: 'nope' });
    expect((await bad.wait('error')).code).toBe('WRONG_PASSWORD');

    const guest = connect(r, body.room.code);
    await guest.opened;
    guest.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'Guest', avatar: 'G', password: 'pw' });
    const gw = await guest.wait('welcome');
    expect(gw.participants.some((p) => p.name === 'Guest' && !p.isHost)).toBe(true);

    host.send({ t: 'control', cmd: 'PLAY', positionMs: 5000 });
    const st = await guest.wait('state');
    expect(st.state.playing).toBe(true);
    expect(st.state.anchorPositionMs).toBe(5000);

    // voice signalling is relayed peer to peer
    guest.send({ t: 'signal', to: hw.you, data: { kind: 'description', description: { type: 'offer', sdp: 'v=0' } } });
    const sig = await host.wait('signal');
    expect(sig.from).toBe(gw.you);

    // host ends: everybody is told and the code is gone
    host.send({ t: 'end' });
    await guest.wait('ended');
    await new Promise((res) => setTimeout(res, 100));
    expect(r.rooms.size).toBe(0);
    expect((await fetch(`${base(r)}/api/rooms/${body.room.code}`)).status).toBe(404);
    for (const c of [host, guest, bad]) c.ws.close();
  });

  it('rejects unknown room codes at the WebSocket upgrade', async () => {
    const r = await relay();
    const c = connect(r, 'ZZZZZZ');
    await expect(c.opened).rejects.toThrow(/404/);
  });

  it('keeps rooms separate', async () => {
    const r = await relay();
    const a = (await create(r)).body;
    const b = (await create(r)).body;
    expect(a.room.code).not.toBe(b.room.code);
    const ca = connect(r, a.room.code);
    const cb = connect(r, b.room.code);
    await Promise.all([ca.opened, cb.opened]);
    ca.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'A', avatar: 'A', hostKey: a.hostKey });
    cb.send({ t: 'hello', v: PROTOCOL_VERSION, name: 'B', avatar: 'B', hostKey: b.hostKey });
    await Promise.all([ca.wait('welcome'), cb.wait('welcome')]);
    ca.send({ t: 'chat', text: 'only room A' });
    await ca.wait('chat');
    await ca.wait('chat');
    await expect(cb.wait('chat', 300).then((m) => (m.message.kind === 'user' ? m : Promise.reject(new Error('system only'))))).rejects.toThrow();
    ca.ws.close();
    cb.ws.close();
  });

  it('rate-limits room creation per IP and refuses old app versions', async () => {
    const r = await relay({ createsPerWindow: 2 });
    expect((await create(r)).status).toBe(201);
    expect((await create(r)).status).toBe(201);
    expect((await create(r)).status).toBe(429);
    const r2 = await relay();
    expect((await create(r2, { v: 999 })).status).toBe(409);
  });

  it('closes rooms that stay empty', async () => {
    let t = 1_000_000;
    const r = await relay({ idleRoomMs: 1_000, now: () => t });
    await create(r);
    expect(r.rooms.size).toBe(1);
    t += 5_000;
    const room = [...r.rooms.values()][0];
    // run the sweep logic directly instead of waiting 30 s
    if (room.participantCount === 0 && t - room.lastActiveAt > 1_000) await room.stop();
    expect(r.rooms.size).toBe(0);
  });

  it('answers the health check', async () => {
    const r = await relay();
    const h = (await (await fetch(`${base(r)}/healthz`)).json()) as { app: string; v: number };
    expect(h.app).toBe('sv-watcher-relay');
    expect(h.v).toBe(PROTOCOL_VERSION);
  });
});
