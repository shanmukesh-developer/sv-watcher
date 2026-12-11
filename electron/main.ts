// SV Watcher - Electron main process.
import { app, BrowserWindow, dialog, ipcMain, protocol, session, shell, screen, type IpcMainInvokeEvent } from 'electron';
import { join, basename, extname } from 'node:path';
import { createReadStream, statSync, existsSync, writeFileSync, unlinkSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { AppDb } from './services/db';
import { RoomServer } from './services/roomServer';
import { Discovery } from './services/discovery';
import { sampledFingerprint } from './services/fingerprint';
import { lanAddresses, probeHost, portFree, sameSubnet, explainProbeFailure } from './services/netDiag';
import { MpvController, findMpv, mpvVersion } from './services/mpv';
import { DEFAULT_PORT, PROTOCOL_VERSION, isValidRoomCode, normalizeRoomCode } from '../shared/protocol';

/** Only https relays (or a local one for testing) are allowed. */
function relayBase(server: unknown): string {
  const raw = typeof server === 'string' ? server.trim().replace(/\/+$/, '') : '';
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error('The online server address in Settings → Network is not valid.');
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('The online server must use https://');
  return `${u.protocol}//${u.host}`;
}

/** The free relay sleeps when idle and needs up to a minute to wake, so allow a long first answer. */
async function relayFetch(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(75_000) });
  } catch (e) {
    const name = (e as Error).name;
    throw new Error(name === 'TimeoutError' ? 'The online server did not answer. Check your internet connection and try again.' : 'Could not reach the online server. Check your internet connection.');
  }
}

const isDev = !!process.env.SVW_DEV_URL;

// Separate profiles let you run two instances on one PC for testing: `SV Watcher.exe --profile=b`
const profileArg = process.argv.find((a) => a.startsWith('--profile='));
if (profileArg) {
  const p = profileArg.split('=')[1].replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
  if (p) app.setPath('userData', join(process.env.SVW_DATA_ROOT || app.getPath('appData'), `SV Watcher-${p}`));
}

// Hardware acceleration switch (must be decided before the app is ready, so it lives in a tiny flag file).
const gpuFlagFile = () => join(app.getPath('userData'), 'gpu-off.flag');
if (existsSync(gpuFlagFile())) app.disableHardwareAcceleration();

// Chromium feature for selecting embedded audio tracks in the built-in engine.
app.commandLine.appendSwitch('enable-blink-features', 'AudioVideoTracks');
app.commandLine.appendSwitch('enable-features', 'PlatformHEVCDecoderSupport');
if (process.env.SVW_E2E === '1') {
  // synthetic mic so two test instances can run real WebRTC voice without hardware or prompts
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'svmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: false } },
]);

let win: BrowserWindow | null = null;
let db: AppDb;
let room: RoomServer | null = null;
const discovery = new Discovery();
const mediaTokens = new Map<string, { path: string; mediaId: number }>();

// ------------------------------------------------------------------ validation helpers
const str = (v: unknown, max = 500): string => {
  if (typeof v !== 'string' || v.length > max) throw new Error('Invalid argument');
  return v;
};
const num = (v: unknown, min = -Infinity, max = Infinity): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error('Invalid argument');
  return v;
};
const bool = (v: unknown): boolean => {
  if (typeof v !== 'boolean') throw new Error('Invalid argument');
  return v;
};
function handle(channel: string, fn: (e: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
  ipcMain.handle(channel, async (e, ...args) => {
    if (!win || e.sender !== win.webContents) throw new Error('Untrusted sender');
    return fn(e, ...args);
  });
}

const VIDEO_EXT = ['mp4', 'mkv', 'avi', 'mov', 'webm', 'm4v', 'ts', 'm2ts', 'wmv', 'flv'];
const AUDIO_EXT = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'wma'];
const SUB_EXT = ['srt', 'ass', 'ssa', 'vtt'];
const MIME: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo', ts: 'video/mp2t', m2ts: 'video/mp2t', wmv: 'video/x-ms-wmv', flv: 'video/x-flv',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac', m4a: 'audio/mp4', ogg: 'audio/ogg', opus: 'audio/ogg', wma: 'audio/x-ms-wma',
};

async function registerMedia(path: string) {
  const st = await stat(path);
  if (!st.isFile()) throw new Error('Not a file');
  const fileName = basename(path);
  const { fingerprint } = await sampledFingerprint(path);
  const mediaId = db.addRecentMedia(path, fileName, 0);
  const token = randomBytes(16).toString('hex');
  mediaTokens.set(token, { path, mediaId });
  const ext = extname(path).slice(1).toLowerCase();
  return { token, url: `svmedia://media/${token}`, fileName, fileSize: st.size, fingerprint, mediaId, isAudio: AUDIO_EXT.includes(ext), ext };
}

// ------------------------------------------------------------------ media protocol (range requests, token-gated)
function setupMediaProtocol() {
  protocol.handle('svmedia', (request) => {
    const url = new URL(request.url);
    const token = url.pathname.replace(/^\//, '');
    const entry = mediaTokens.get(token);
    if (!entry) return new Response('Not found', { status: 404 });
    let size: number;
    try {
      size = statSync(entry.path).size;
    } catch {
      return new Response('Media file unavailable', { status: 410 });
    }
    const type = MIME[extname(entry.path).slice(1).toLowerCase()] ?? 'application/octet-stream';
    const range = request.headers.get('range');
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range);
      if (m) {
        if (m[1]) start = Number(m[1]);
        if (m[2]) end = Math.min(Number(m[2]), size - 1);
        if (!m[1] && m[2]) {
          start = Math.max(0, size - Number(m[2]));
          end = size - 1;
        }
        status = 206;
      }
    }
    if (start > end || start >= size) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    const stream = createReadStream(entry.path, { start, end, highWaterMark: 1024 * 1024 });
    const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1) };
    if (status === 206) headers['content-range'] = `bytes ${start}-${end}/${size}`;
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream, { status, headers });
  });
}

// ------------------------------------------------------------------ security: CSP + permissions
function setupSecurity() {
  const devOrigin = process.env.SVW_DEV_URL ?? '';
  const csp = [
    "default-src 'self'",
    `script-src 'self'${isDev ? " 'unsafe-inline' " + devOrigin : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' svmedia: blob: mediastream:",
    "font-src 'self' data:",
    `connect-src 'self' ws: wss: svmedia:${isDev ? ' ' + devOrigin + ' ' + devOrigin.replace('http', 'ws') : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "frame-src 'none'",
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
    cb({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
  const allowed = new Set(['media', 'speaker-selection', 'fullscreen', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(allowed.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));
}

// ------------------------------------------------------------------ window
function createWindow() {
  const { width, height } = screen.getPrimaryDisplay().workAreaSize;
  win = new BrowserWindow({
    width: Math.min(1520, Math.max(1280, width - 80)),
    height: Math.min(940, Math.max(720, height - 60)),
    minWidth: 1280,
    minHeight: 720,
    backgroundColor: '#060608',
    title: 'SV Watcher',
    icon: join(__dirname, '../build/icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#060608', symbolColor: '#c4b5fd', height: 40 },
    show: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      backgroundThrottling: false, // keep sync + voice timers accurate when the window is in the background
    },
  });
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!isDev || !url.startsWith(process.env.SVW_DEV_URL!)) e.preventDefault();
  });
  win.on('enter-full-screen', () => win?.webContents.send('window:fullscreen', true));
  win.on('leave-full-screen', () => win?.webContents.send('window:fullscreen', false));
  const relayout = () => mpvHost.relayout();
  win.on('move', relayout);
  win.on('resize', relayout);
  win.on('minimize', () => mpvHost.setVisible(false));
  win.on('restore', () => mpvHost.setVisible(true));
  win.on('closed', () => {
    win = null;
  });
  if (isDev) void win.loadURL(process.env.SVW_DEV_URL!);
  else void win.loadFile(join(__dirname, '../dist/index.html'));
}

// ------------------------------------------------------------------ mpv host window management
const mpvHost = {
  ctrl: null as MpvController | null,
  child: null as BrowserWindow | null,
  rect: null as { x: number; y: number; width: number; height: number } | null,
  visible: true,
  async ensure(): Promise<MpvController> {
    const settings = db.getSettings();
    const bin = await findMpv(settings.mpvPath as string | undefined, process.resourcesPath, app.getAppPath());
    if (!bin) throw new Error('MPV_NOT_FOUND');
    if (!this.child || this.child.isDestroyed()) {
      this.child = new BrowserWindow({
        parent: win!,
        frame: false,
        show: false,
        resizable: false,
        movable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        backgroundColor: '#000000',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
      });
      void this.child.loadURL('about:blank');
    }
    if (!this.ctrl || !this.ctrl.running) {
      this.ctrl?.removeAllListeners();
      const ctrl = new MpvController(bin);
      const handle = this.child.getNativeWindowHandle();
      const wid = handle.length >= 8 ? handle.readBigUInt64LE(0).toString() : String(handle.readUInt32LE(0));
      await ctrl.start(wid, { hwdec: (settings.hwdec as string) || 'auto-safe' });
      ctrl.on('change', (s) => win?.webContents.send('mpv:event', { type: 'change', snap: s }));
      ctrl.on('loaded', () => win?.webContents.send('mpv:event', { type: 'loaded', snap: ctrl.snap }));
      ctrl.on('error', (m) => win?.webContents.send('mpv:event', { type: 'error', message: m }));
      ctrl.on('exit', () => win?.webContents.send('mpv:event', { type: 'exit' }));
      this.ctrl = ctrl;
    }
    this.relayout();
    return this.ctrl;
  },
  setRect(r: { x: number; y: number; width: number; height: number } | null) {
    this.rect = r;
    this.relayout();
  },
  setVisible(v: boolean) {
    this.visible = v;
    this.relayout();
  },
  relayout() {
    if (!this.child || this.child.isDestroyed() || !win) return;
    if (!this.rect || !this.visible || win.isMinimized() || this.rect.width < 10) {
      this.child.hide();
      return;
    }
    const cb = win.getContentBounds();
    const zoom = win.webContents.getZoomFactor();
    this.child.setBounds({
      x: Math.round(cb.x + this.rect.x * zoom),
      y: Math.round(cb.y + this.rect.y * zoom),
      width: Math.round(this.rect.width * zoom),
      height: Math.round(this.rect.height * zoom),
    });
    if (!this.child.isVisible()) this.child.showInactive();
  },
  async destroy() {
    await this.ctrl?.stop();
    this.ctrl = null;
    if (this.child && !this.child.isDestroyed()) this.child.destroy();
    this.child = null;
  },
};

// ------------------------------------------------------------------ IPC
function setupIpc() {
  handle('app:info', () => ({ e2e: process.env.SVW_E2E === '1', version: app.getVersion(), platform: process.platform, electron: process.versions.electron, chrome: process.versions.chrome, lan: lanAddresses(), userData: app.getPath('userData').replace(app.getPath('home'), '~') }));

  // profile + settings
  handle('db:getProfile', () => db.getUser());
  handle('db:setProfile', (_e, name, avatar) => {
    const id = db.getUser()?.id ?? randomBytes(8).toString('hex');
    db.setUser(id, str(name, 32), str(avatar, 8));
    return db.getUser();
  });
  handle('db:getSettings', () => db.getSettings());
  handle('db:setSetting', (_e, key, value) => {
    const k = str(key, 64);
    if (!/^[a-zA-Z0-9_.]+$/.test(k)) throw new Error('Invalid key');
    if (JSON.stringify(value ?? null).length > 10_000) throw new Error('Value too large');
    db.setSetting(k, value);
    if (k === 'hwAccel') {
      if (value === false) writeFileSync(gpuFlagFile(), '1');
      else if (existsSync(gpuFlagFile())) unlinkSync(gpuFlagFile());
    }
    return true;
  });
  handle('db:recentRooms', () => db.recentRooms());
  handle('db:addRecentRoom', (_e, r) => {
    const o = r as Record<string, unknown>;
    db.addRecentRoom({ id: str(o.id, 64), room_name: str(o.room_name, 64), host_name: str(o.host_name, 64), address: str(o.address, 64), code: str(o.code, 8) });
    return true;
  });
  handle('db:recentMedia', () => db.recentMedia());
  handle('db:removeMedia', (_e, id) => db.removeMedia(num(id, 0)));
  handle('db:people', () => db.people());
  handle('db:touchPerson', (_e, name, avatar) => db.touchPerson(str(name, 32), str(avatar, 8)));
  handle('db:clearHistory', () => db.clearHistory());

  // media
  handle('media:open', async () => {
    const r = await dialog.showOpenDialog(win!, {
      title: 'Choose your movie file',
      properties: ['openFile'],
      filters: [
        { name: 'Movies & audio', extensions: [...VIDEO_EXT, ...AUDIO_EXT] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return registerMedia(r.filePaths[0]);
  });
  // automated end-to-end tests only (SVW_E2E=1): open a file without the native dialog
  if (process.env.SVW_E2E === '1') handle('media:e2eOpen', async (_e, p) => registerMedia(str(p, 1000)));
  handle('media:openRecent', async (_e, id) => {
    const path = db.mediaPath(num(id, 0));
    if (!path) throw new Error('This file is no longer in your library.');
    try {
      return await registerMedia(path);
    } catch {
      throw new Error('MEDIA_UNAVAILABLE');
    }
  });
  handle('media:update', (_e, mediaId, fields) => {
    const f = fields as Record<string, unknown>;
    db.updateMedia(num(mediaId, 0), { duration: f.duration === undefined ? undefined : num(f.duration, 0), position: f.position === undefined ? undefined : num(f.position, 0) });
  });
  handle('media:openSubtitle', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a subtitle file', properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: SUB_EXT }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    if ((await stat(p)).size > 8 * 1024 * 1024) throw new Error('Subtitle file is too large.');
    const raw = await readFile(p);
    // handle UTF-16 BOMs that some subtitle editors produce
    let text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString('utf16le') : raw.toString('utf8');
    text = text.replace(/^﻿/, '');
    return { name: basename(p), ext: extname(p).slice(1).toLowerCase(), text };
  });

  // room hosting
  handle('room:create', async (_e, opts) => {
    const o = opts as Record<string, unknown>;
    if (room) await stopRoom();
    const settings = db.getSettings();
    const server = new RoomServer({
      name: str(o.name, 64),
      hostName: str(o.hostName, 32),
      password: o.password ? str(o.password, 64) : undefined,
      maxParticipants: num(o.maxParticipants, 2, 16),
      voiceAllowed: bool(o.voiceAllowed),
      guestControl: bool(o.guestControl),
      port: Number(settings.port) || DEFAULT_PORT,
    });
    const port = await server.start();
    room = server;
    if (settings.lanDiscovery !== false && o.visible !== false) {
      discovery.publish({ code: server.room.code, name: server.room.name, hostName: server.room.hostName, locked: server.room.locked, max: server.room.maxParticipants, port, participants: 0 });
    }
    server.onChange = ({ participants }) => {
      if (o.visible !== false) discovery.updateCount(participants);
    };
    return { room: server.room, port, hostKey: server.hostKey, addresses: lanAddresses().map((a) => a.address) };
  });
  handle('room:stop', () => stopRoom());

  // online rooms: the relay server hosts the room so friends on other networks can join
  handle('online:create', async (_e, server, opts) => {
    const base = relayBase(server);
    const o = opts as Record<string, unknown>;
    const body = {
      v: PROTOCOL_VERSION,
      name: str(o.name, 64),
      hostName: str(o.hostName, 32),
      password: o.password ? str(o.password, 64) : undefined,
      maxParticipants: num(o.maxParticipants, 2, 16),
      voiceAllowed: bool(o.voiceAllowed),
      guestControl: bool(o.guestControl),
    };
    const res = await relayFetch(`${base}/api/rooms`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = (await res.json().catch(() => ({}))) as { room?: unknown; hostKey?: string; message?: string };
    if (!res.ok || !j.room || !j.hostKey) throw new Error(j.message || `The online server answered ${res.status}.`);
    return { room: j.room, hostKey: j.hostKey, wsUrl: `${base.replace(/^http/, 'ws')}/room/${(j.room as { code: string }).code}` };
  });
  handle('online:lookup', async (_e, server, code) => {
    const base = relayBase(server);
    const c = normalizeRoomCode(str(code, 16));
    if (!isValidRoomCode(c)) return { found: false as const };
    const res = await relayFetch(`${base}/api/rooms/${c}`, {});
    if (res.status === 404) return { found: false as const };
    if (!res.ok) throw new Error(`The online server answered ${res.status}.`);
    const j = (await res.json()) as Record<string, unknown>;
    return { found: true as const, room: j, wsUrl: `${base.replace(/^http/, 'ws')}/room/${c}` };
  });
  handle('online:ping', async (_e, server) => {
    const t0 = Date.now();
    const res = await relayFetch(`${relayBase(server)}/healthz`, {});
    return { ok: res.ok, ms: Date.now() - t0 };
  });
  handle('room:status', () => (room ? { room: room.room, port: room.port, participants: room.participantCount } : null));

  // discovery
  discovery.onUpdate = (rooms) => win?.webContents.send('discovery:update', rooms);
  handle('discovery:start', () => {
    discovery.startBrowsing();
    return discovery.list();
  });
  handle('discovery:refresh', () => {
    discovery.refresh();
    return true;
  });
  handle('discovery:findCode', async (_e, code, timeoutMs) => {
    const c = normalizeRoomCode(str(code, 16));
    discovery.startBrowsing();
    const until = Date.now() + num(timeoutMs ?? 5000, 500, 15000);
    while (Date.now() < until) {
      const hit = discovery.list().find((r) => r.code === c);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 250));
    }
    return null;
  });

  // network diagnostics
  handle('net:probe', async (_e, host, port, viaMdns) => {
    const h = str(host, 64);
    if (!/^[a-zA-Z0-9.-]+$/.test(h)) throw new Error('Invalid host');
    const p = num(port, 1, 65535);
    const r = await probeHost(h, p);
    if (r.ok) return { ...r };
    const sub = lanAddresses().some((a) => /^\d+\.\d+\.\d+\.\d+$/.test(h) && sameSubnet(a.address, h, a.netmask));
    return { ...r, explain: explainProbeFailure(r, { discoveredViaMdns: !!viaMdns, sameSubnet: sub }) };
  });
  /** Pick the first address of a discovered room that actually answers. */
  handle('net:resolveRoom', async (_e, addresses, port) => {
    const list = (Array.isArray(addresses) ? addresses : []).slice(0, 6).map((a) => str(a, 64));
    const p = num(port, 1, 65535);
    const results = await Promise.all(list.map((a) => probeHost(a, p, 2500).then((r) => ({ a, r }))));
    const ok = results.find((x) => x.r.ok);
    if (ok) return { ok: true, address: ok.a };
    const first = results[0]?.r;
    if (!first || first.ok) return { ok: false, explain: { title: 'Host unavailable', detail: 'The room was found but no address answered.', isolation: false } };
    const sub = lanAddresses().some((l) => list.some((a) => sameSubnet(l.address, a, l.netmask)));
    return { ok: false, explain: explainProbeFailure(first, { discoveredViaMdns: true, sameSubnet: sub }) };
  });
  handle('net:diagnostics', async () => {
    const settings = db.getSettings();
    const port = Number(settings.port) || DEFAULT_PORT;
    const lan = lanAddresses();
    const hosting = room ? { port: room.port, self: await probeHost('127.0.0.1', room.port, 1500) } : null;
    const lanSelf = room && lan[0] ? await probeHost(lan[0].address, room.port, 1500) : null;
    return { lan, port, portFree: room ? null : await portFree(port), hosting, lanSelf, discovered: discovery.list().length, mdnsEnabled: settings.lanDiscovery !== false };
  });

  // mpv engine
  handle('mpv:available', async () => {
    const settings = db.getSettings();
    const bin = await findMpv(settings.mpvPath as string | undefined, process.resourcesPath, app.getAppPath());
    return bin ? { path: bin.replace(app.getPath('home'), '~'), version: await mpvVersion(bin) } : null;
  });
  handle('mpv:pickBinary', async () => {
    const r = await dialog.showOpenDialog(win!, { title: 'Locate mpv.exe', properties: ['openFile'], filters: [{ name: 'mpv', extensions: ['exe'] }] });
    if (r.canceled || !r.filePaths[0]) return null;
    const v = await mpvVersion(r.filePaths[0]);
    if (!v || !/mpv/i.test(v)) throw new Error('That file is not mpv.');
    db.setSetting('mpvPath', r.filePaths[0]);
    return { version: v };
  });
  handle('mpv:load', async (_e, token) => {
    const entry = mediaTokens.get(str(token, 64));
    if (!entry) throw new Error('Unknown media');
    const ctrl = await mpvHost.ensure();
    await ctrl.command(['loadfile', entry.path, 'replace']);
    return true;
  });
  const MPV_ALLOWED_PROPS = new Set(['pause', 'speed', 'volume', 'mute', 'sid', 'aid', 'sub-delay', 'audio-delay', 'video-aspect-override', 'hwdec', 'sub-visibility']);
  handle('mpv:set', async (_e, name, value) => {
    const n = str(name, 32);
    if (!MPV_ALLOWED_PROPS.has(n)) throw new Error('Property not allowed');
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error('Invalid value');
    if (!mpvHost.ctrl) throw new Error('mpv is not running');
    await mpvHost.ctrl.setProp(n, value as string | number | boolean);
    return true;
  });
  handle('mpv:seek', async (_e, ms) => {
    if (!mpvHost.ctrl) throw new Error('mpv is not running');
    await mpvHost.ctrl.command(['seek', num(ms, 0) / 1000, 'absolute+exact']);
    return true;
  });
  handle('mpv:addSub', async () => {
    if (!mpvHost.ctrl) throw new Error('mpv is not running');
    const r = await dialog.showOpenDialog(win!, { title: 'Choose a subtitle file', properties: ['openFile'], filters: [{ name: 'Subtitles', extensions: SUB_EXT }] });
    if (r.canceled || !r.filePaths[0]) return false;
    await mpvHost.ctrl.command(['sub-add', r.filePaths[0], 'select']);
    return true;
  });
  handle('mpv:position', () => (mpvHost.ctrl ? { positionMs: mpvHost.ctrl.positionMs(), snap: mpvHost.ctrl.snap } : null));
  handle('mpv:rect', (_e, rect) => {
    if (rect === null) return mpvHost.setRect(null);
    const r = rect as Record<string, unknown>;
    mpvHost.setRect({ x: num(r.x), y: num(r.y), width: num(r.width, 0), height: num(r.height, 0) });
  });
  handle('mpv:visible', (_e, v) => mpvHost.setVisible(bool(v)));
  handle('mpv:destroy', () => mpvHost.destroy());

  // window
  handle('window:toggleFullscreen', () => {
    win?.setFullScreen(!win.isFullScreen());
    return win?.isFullScreen();
  });
  handle('window:setFullscreen', (_e, v) => {
    win?.setFullScreen(bool(v));
    return win?.isFullScreen();
  });
  handle('window:titleBar', (_e, hidden) => {
    if (bool(hidden)) win?.setTitleBarOverlay({ color: '#000000', symbolColor: '#000000', height: 1 });
    else win?.setTitleBarOverlay({ color: '#060608', symbolColor: '#c4b5fd', height: 40 });
  });
  handle('shell:openExternal', (_e, url) => {
    const u = str(url, 300);
    if (!/^https:\/\/(github\.com|mpv\.io|sourceforge\.net)\//.test(u)) throw new Error('URL not allowed');
    return shell.openExternal(u);
  });
}

async function stopRoom() {
  discovery.unpublish();
  if (room) {
    const r = room;
    room = null;
    await r.stop();
  }
}

// ------------------------------------------------------------------ lifecycle
app.whenReady().then(async () => {
  db = new AppDb(join(app.getPath('userData'), 'svwatcher.sqlite'));
  await db.open();
  setupSecurity();
  setupMediaProtocol();
  setupIpc();
  createWindow();
});

app.on('window-all-closed', async () => {
  await mpvHost.destroy();
  await stopRoom();
  discovery.destroy();
  app.quit();
});

app.on('before-quit', () => {
  void mpvHost.destroy();
});
