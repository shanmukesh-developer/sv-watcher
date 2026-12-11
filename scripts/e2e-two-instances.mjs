// End-to-end acceptance test: two real SV Watcher instances (separate profiles + processes) on this PC.
// Covers: create room, mDNS discovery by code, join, media compatibility, scheduled PLAY, PAUSE, SEEK,
// drift between the two players, chat, and real WebRTC voice (synthetic mic).
// Usage: npm run build && node scripts/e2e-two-instances.mjs <path-to-video> [screenshotDir]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import electronPath from 'electron';

const video = process.argv[2];
const shots = process.argv[3] ?? 'e2e-shots';
if (!video) {
  console.error('usage: node scripts/e2e-two-instances.mjs <video file> [screenshotDir]');
  process.exit(2);
}
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

function launch(profile, port) {
  // SVW_APP_EXE=release/win-unpacked/SV Watcher.exe tests the packaged build instead of the dev build
  const exe = process.env.SVW_APP_EXE;
  const p = spawn(exe || electronPath, [...(exe ? [] : ['.']), `--profile=${profile}`, `--remote-debugging-port=${port}`], { env: { ...process.env, SVW_E2E: '1' }, stdio: 'ignore' });
  return p;
}

async function cdp(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page' && !t.url.startsWith('about:') && !t.url.startsWith('devtools'));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((r, j) => {
          ws.onopen = r;
          ws.onerror = j;
        });
        let id = 0;
        const pending = new Map();
        ws.onmessage = (ev) => {
          const m = JSON.parse(ev.data);
          if (m.id && pending.has(m.id)) {
            pending.get(m.id)(m);
            pending.delete(m.id);
          }
        };
        const send = (method, params = {}) =>
          new Promise((r) => {
            const i2 = ++id;
            pending.set(i2, r);
            ws.send(JSON.stringify({ id: i2, method, params }));
          });
        const ev = async (expr) => {
          const r = await send('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
          if (r.result?.exceptionDetails) throw new Error(`${port}: ${r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text}`);
          return r.result?.result?.value;
        };
        const shot = async (name) => {
          const r = await send('Page.captureScreenshot', { format: 'png' });
          writeFileSync(join(shots, `${name}.png`), Buffer.from(r.result.data, 'base64'));
        };
        return { ev, shot, close: () => ws.close() };
      }
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error(`no CDP on ${port}`);
}

const waitFor = async (c, expr, timeout = 15000, label = expr) => {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await c.ev(`return !!(${expr})`).catch(() => false)) return true;
    await sleep(200);
  }
  throw new Error(`timeout: ${label}`);
};

const pa = launch('e2eA', 9301);
const pb = launch('e2eB', 9302);
let A, B;
try {
  A = await cdp(9301);
  B = await cdp(9302);
  for (const [c, name, av] of [
    [A, 'Asha', '🎬'],
    [B, 'Ravi', '🍿'],
  ]) {
    await waitFor(c, 'window.__svw && window.__svw.useApp.getState().ready', 20000, 'app ready');
    await c.ev(`const a = window.__svw.useApp.getState(); if (!a.profile) { await a.setProfile(${JSON.stringify(name)}, ${JSON.stringify(av)}); } return true`);
  }
  await sleep(1800); // splash
  await A.shot('01-home-host');

  // ---- host creates a room (SVW_E2E_ONLINE=<relay url> tests an online room through the relay instead of the LAN)
  const ONLINE = process.env.SVW_E2E_ONLINE;
  if (ONLINE) {
    for (const c of [A, B]) await c.ev(`await window.__svw.useApp.getState().set('onlineServer', ${JSON.stringify(ONLINE)}); return true`);
    await A.ev(`window.__svw.useApp.getState().go('create'); await window.__svw.useSession.getState().hostOnline({ name: 'E2E online night', password: 'popcorn', maxParticipants: 8, voiceAllowed: true, guestControl: false }); return true`);
    const room = await A.ev(`const s = window.__svw.useSession.getState(); return { code: s.room.code, online: s.online, locked: s.room.locked }`);
    check('host created online room', !!room.code && room.online && room.locked, `code ${room.code} via ${ONLINE}`);
    await sleep(500);
    await A.shot('02-room-created');
    const look = await B.ev(`return await window.svw.online.lookup(${JSON.stringify(ONLINE)}, ${JSON.stringify(room.code.toLowerCase())})`);
    check('guest found the room by code on the online server', look.found, look.found ? look.room.name : 'not found');
    const wrong = await B.ev(`try { await window.__svw.useSession.getState().joinOnline(${JSON.stringify(look.wsUrl)}, ${JSON.stringify(room.code)}, 'wrong'); return 'joined?!'; } catch (e) { return e.code }`);
    check('wrong password refused online', wrong === 'WRONG_PASSWORD', wrong);
    await B.ev(`await window.__svw.useSession.getState().joinOnline(${JSON.stringify(look.wsUrl)}, ${JSON.stringify(room.code)}, 'popcorn'); window.__svw.useApp.getState().go('watch'); return true`);
  } else {
  await A.ev(`await window.__svw.useSession.getState().host({ name: 'E2E movie night', maxParticipants: 8, voiceAllowed: true, guestControl: false, visible: true }); window.__svw.useApp.getState().go('create'); return true`);
  const room = await A.ev(`const s = window.__svw.useSession.getState(); return { code: s.room.code, port: s.hostInfo.port, addrs: s.hostInfo.addresses }`);
  check('host created room', !!room.code, `code ${room.code}, port ${room.port}, LAN ${room.addrs.join(', ')}`);
  await sleep(500);
  await A.shot('02-room-created');

  // ---- guest discovers by code over mDNS, then joins via LAN address
  const found = await B.ev(`return await window.svw.discovery.findCode(${JSON.stringify(room.code)}, 8000)`);
  check('guest discovered room by code over mDNS', !!found, found ? `addresses ${found.addresses.join(', ')}` : 'not found');
  const target = found ? await B.ev(`return await window.svw.net.resolveRoom(${JSON.stringify(found.addresses)}, ${found.port})`) : { ok: false };
  const addr = target.ok ? target.address : '127.0.0.1';
  check('guest reached host over LAN address', target.ok, addr);
  await B.ev(`await window.__svw.useSession.getState().join('ws://${addr}:${room.port}', undefined, { address: '${addr}:${room.port}' }); window.__svw.useApp.getState().go('watch'); return true`);
  }
  await waitFor(A, `window.__svw.useSession.getState().participants.filter(p => p.connected).length === 2`, 8000, 'host sees 2 participants');
  check('host sees guest in waiting room', true);
  await A.shot('03-waiting-room');

  // ---- both pick their local copy
  for (const c of [A, B]) {
    await c.ev(`window.__svw.useApp.getState().go('watch'); const m = await window.svw.media.e2eOpen(${JSON.stringify(video)}); window.__svw.useSession.getState().setMedia(m); return true`);
  }
  await waitFor(B, `(() => { const s = window.__svw.useSession.getState(); const me = s.participants.find(p => p.id === s.you); return me && me.compat === 'matched'; })()`, 20000, 'guest matched');
  const info = await A.ev(`return window.__svw.useSession.getState().mediaInfo`);
  check('both copies MATCHED by fingerprint', true, `${info.fileName} ${info.width}x${info.height} ${(info.durationMs / 1000).toFixed(1)}s`);

  const positions = async () => {
    const q = `const v = document.querySelector('video'); return { t: performance.timeOrigin + performance.now(), pos: v.currentTime * 1000, paused: v.paused, rate: v.playbackRate }`;
    const [a, b] = await Promise.all([A.ev(q), B.ev(q)]);
    const bAtA = b.pos + (b.paused ? 0 : (a.t - b.t) * b.rate);
    return { a, b, diff: a.pos - bAtA };
  };

  // ---- PLAY (scheduled)
  await A.ev(`window.__svw.useSession.getState().control('PLAY', 0); return true`);
  await sleep(2500);
  let p = await positions();
  check('PLAY: both laptops playing', !p.a.paused && !p.b.paused, `A ${p.a.pos.toFixed(0)}ms B ${p.b.pos.toFixed(0)}ms`);
  await sleep(4000);
  const diffs = [];
  for (let i = 0; i < 10; i++) {
    diffs.push((await positions()).diff);
    await sleep(300);
  }
  const med = [...diffs].sort((x, y) => Math.abs(x) - Math.abs(y))[Math.floor(diffs.length / 2)];
  check('playback drift between the two players < 80 ms', Math.abs(med) < 80, `median ${med.toFixed(1)} ms, samples ${diffs.map((d) => d.toFixed(0)).join(',')}`);
  await B.shot('04-guest-playing');
  await A.shot('04-host-playing');

  // ---- chat
  await B.ev(`window.__svw.useSession.getState().sendChat('Hello from Ravi, jump to 0:05'); return true`);
  await waitFor(A, `window.__svw.useSession.getState().chat.some(m => m.text.includes('Hello from Ravi'))`, 5000, 'chat delivered');
  check('text chat delivered guest → host', true);

  // ---- PAUSE
  await A.ev(`const s = window.__svw.useSession.getState(); s.control('PAUSE', 0); return true`);
  await sleep(1200);
  p = await positions();
  check('PAUSE: both paused', p.a.paused && p.b.paused, `A ${p.a.pos.toFixed(0)} B ${p.b.pos.toFixed(0)} Δ ${Math.abs(p.a.pos - p.b.pos).toFixed(0)}ms`);
  check('PAUSE: same frame (< 80 ms apart)', Math.abs(p.a.pos - p.b.pos) < 80);

  // ---- SEEK forward while paused, then play
  const dur = info.durationMs;
  const seekTo = Math.min(dur - 8000, Math.max(3000, Math.round(dur * 0.5)));
  await A.ev(`window.__svw.useSession.getState().control('SEEK', ${seekTo}); return true`);
  await sleep(1500);
  p = await positions();
  check('SEEK: both at the requested position', Math.abs(p.a.pos - seekTo) < 150 && Math.abs(p.b.pos - seekTo) < 150, `target ${seekTo} A ${p.a.pos.toFixed(0)} B ${p.b.pos.toFixed(0)}`);
  await A.ev(`window.__svw.useSession.getState().control('PLAY', ${seekTo}); return true`);
  await sleep(4000);
  p = await positions();
  check('resume after seek stays in sync (< 80 ms)', !p.a.paused && !p.b.paused && Math.abs(p.diff) < 80, `Δ ${p.diff.toFixed(1)} ms`);

  // ---- guest cannot control; seek request reaches host
  await B.ev(`window.__svw.useSession.getState().requestSeek(1000); return true`);
  await waitFor(A, `window.__svw.useSession.getState().seekRequests.length > 0`, 4000, 'seek request');
  check('guest seek request reaches host for approval', true);
  await A.shot('05-seek-request');
  await A.ev(`const s = window.__svw.useSession.getState(); s.resolveSeekRequest(s.seekRequests[0].id, false); return true`);

  // ---- voice (real WebRTC, synthetic microphone)
  await A.ev(`await window.__svw.useSession.getState().toggleVoice(); return true`);
  await B.ev(`await window.__svw.useSession.getState().toggleVoice(); return true`);
  await waitFor(A, `Object.values(window.__svw.useSession.getState().voice.peers).includes('connected')`, 15000, 'voice peer connected (A)');
  await waitFor(B, `Object.values(window.__svw.useSession.getState().voice.peers).includes('connected')`, 15000, 'voice peer connected (B)');
  await sleep(1500);
  // the synthetic mic beeps once a second, so take the peak level over a window
  const peak = (c) => c.ev(`const s = window.__svw.useSession.getState(); const other = s.participants.find(p => p.id !== s.you); let m = 0; for (let i = 0; i < 30; i++) { m = Math.max(m, window.__svw.useSession.getState().voice.levels[other.id] ?? 0); await new Promise(r => setTimeout(r, 100)); } return { peak: m, muted: other.voice.muted }`);
  check('WebRTC voice connected both ways', true);
  const la = await peak(A);
  const lb = await peak(B);
  check('host hears the guest microphone', la.peak > 0.01, `peak level ${la.peak.toFixed(3)}`);
  check('guest hears the host microphone', lb.peak > 0.01, `peak level ${lb.peak.toFixed(3)}`);
  await B.ev(`window.__svw.useSession.getState().setMuted(true); return true`);
  await sleep(800);
  const lvMuted = await peak(A);
  check('mute stops sending audio', lvMuted.muted && lvMuted.peak < 0.01, `peak level ${lvMuted.peak.toFixed(3)}, shown muted: ${lvMuted.muted}`);
  await A.shot('06-voice');
  await B.shot('06-voice-guest');

  // ---- host ends room → guest told
  await A.ev(`await window.__svw.useSession.getState().leave(); return true`);
  await waitFor(B, `window.__svw.useSession.getState().status === 'closed'`, 6000, 'guest notified of end');
  check('ending the room notifies the guest', true, await B.ev(`return window.__svw.useSession.getState().closeReason`));
  await B.shot('07-room-ended');
} catch (e) {
  check('e2e run', false, String(e.message ?? e));
  for (const [n, c] of [['A', A], ['B', B]]) {
    const d = await c?.ev(`const s = window.__svw.useSession.getState(); const v = window.__svw.sessionRefs.voice; return { voice: s.voice, parts: s.participants.map(p => ({ id: p.id, v: p.voice })), you: s.you, toasts: window.__svw.useApp.getState().toasts, enabled: v && v.enabled }`).catch((x) => String(x));
    console.log(n, JSON.stringify(d));
  }
} finally {
  A?.close();
  B?.close();
  pa.kill();
  pb.kill();
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  writeFileSync(join(shots, 'results.json'), JSON.stringify(results, null, 2));
  process.exit(failed ? 1 : 0);
}
