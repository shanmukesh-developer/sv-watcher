import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Lock, RefreshCw, Radar, Hash, Network, Users, ArrowRight, ShieldAlert } from 'lucide-react';
import { Page } from '../components/Shell';
import { Button, Card, ErrorPanel, Field, Input, PageHeader, Pill, cx } from '../components/ui';
import { useApp } from '../stores/app';
import { useSession, joinErrorText, type JoinFailure } from '../stores/session';
import { api, errMsg, type DiscoveredRoom } from '../lib/api';
import { DEFAULT_PORT, PROTOCOL_VERSION, isValidRoomCode, normalizeRoomCode } from '../../shared/protocol';

export function JoinRoomPage() {
  const go = useApp((s) => s.go);
  const settings = useApp((s) => s.settings);
  const session = useSession();
  const [rooms, setRooms] = useState<DiscoveredRoom[]>([]);
  const [scanning, setScanning] = useState(true);
  const [code, setCode] = useState('');
  const [ip, setIp] = useState('');
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<(JoinFailure & { retry?: () => void }) | null>(null);
  const [pwFor, setPwFor] = useState<{ address: string; port: number; name: string; wsUrl?: string; code?: string } | null>(null);
  const [password, setPassword] = useState('');
  const [pwError, setPwError] = useState(false);

  useEffect(() => {
    if (!settings.lanDiscovery) {
      setScanning(false);
      return;
    }
    const off = api.discovery.onUpdate(setRooms);
    void api.discovery.start().then(setRooms);
    const t = setTimeout(() => setScanning(false), 4000);
    return () => {
      off();
      clearTimeout(t);
    };
  }, [settings.lanDiscovery]);

  const refresh = () => {
    setScanning(true);
    void api.discovery.refresh();
    setTimeout(() => setScanning(false), 4000);
  };

  async function connectTo(address: string, p: number, name: string, pw?: string, online?: { wsUrl: string; code: string }) {
    setFailure(null);
    setBusy(name);
    try {
      if (session.room) await session.leave();
      if (online) await session.joinOnline(online.wsUrl, online.code, pw);
      else await session.join(`ws://${address}:${p}`, pw, { address: `${address}:${p}` });
      setPwFor(null);
      setPassword('');
      go('watch');
    } catch (e) {
      const f = joinErrorText(e);
      if (f.code === 'WRONG_PASSWORD' && pw !== undefined) setPwError(true);
      else if (f.code === 'WRONG_PASSWORD') setPwFor({ address, port: p, name, ...online });
      else setFailure({ ...f, retry: () => void connectTo(address, p, name, pw, online) });
    } finally {
      setBusy(null);
    }
  }

  async function joinDiscovered(r: DiscoveredRoom) {
    if (r.v !== PROTOCOL_VERSION) {
      setFailure({ code: 'VERSION', title: 'Different app version', detail: 'This room was created with a different SV Watcher version. Both of you need the same version.' });
      return;
    }
    if (r.participants >= r.max) {
      setFailure({ code: 'ROOM_FULL', title: 'Room is full', detail: `"${r.name}" already has ${r.max} people.` });
      return;
    }
    setBusy(r.key);
    setFailure(null);
    const res = await api.net.resolveRoom(r.addresses, r.port);
    setBusy(null);
    if (!res.ok) {
      setFailure({ code: 'NET', ...res.explain, retry: () => void joinDiscovered(r) });
      return;
    }
    if (r.locked) setPwFor({ address: res.address, port: r.port, name: r.name });
    else void connectTo(res.address, r.port, r.name);
  }

  async function joinByCode() {
    const c = normalizeRoomCode(code);
    if (!isValidRoomCode(c)) {
      setFailure({ code: 'BAD_CODE', title: 'Invalid room code', detail: 'Room codes are 6 letters and numbers, like K7QF2M.' });
      return;
    }
    setBusy('code');
    setFailure(null);
    // look on this Wi-Fi and on the online server at the same time; whichever finds the room wins
    let onlineError: string | null = null;
    const server = settings.onlineServer.trim();
    const lan = settings.lanDiscovery ? api.discovery.findCode(c, 6000).then((r) => (r ? ({ kind: 'lan', r } as const) : null)) : Promise.resolve(null);
    const online = server
      ? api.online
          .lookup(server, c)
          .then((r) => (r.found ? ({ kind: 'online', r } as const) : null))
          .catch((e: unknown) => {
            onlineError = errMsg(e);
            return null;
          })
      : Promise.resolve(null);
    const hit = await new Promise<Awaited<typeof lan> | Awaited<typeof online>>((resolve) => {
      let left = 2;
      const done = (v: Awaited<typeof lan> | Awaited<typeof online>) => {
        left--;
        if (v) resolve(v);
        else if (left === 0) resolve(null);
      };
      void lan.then(done);
      void online.then(done);
    });
    setBusy(null);
    if (!hit) {
      setFailure({
        code: 'NOT_FOUND',
        title: 'No room with that code',
        detail: onlineError
          ? `Not found on this Wi-Fi, and the online server could not be reached (${onlineError}).`
          : 'Check the code with the host. For a same-Wi-Fi room, your network may block discovery: ask the host for their IP address and use “Connect by IP”.',
        retry: () => void joinByCode(),
      });
      return;
    }
    if (hit.kind === 'lan') return void joinDiscovered(hit.r);
    const info = hit.r.room;
    if (info.v !== PROTOCOL_VERSION) {
      setFailure({ code: 'VERSION', title: 'Different app version', detail: 'This room was created with a different SV Watcher version. Both of you need the same version.' });
      return;
    }
    if (info.participants >= info.max) {
      setFailure({ code: 'ROOM_FULL', title: 'Room is full', detail: `"${info.name}" already has ${info.max} people.` });
      return;
    }
    const target = { wsUrl: hit.r.wsUrl, code: info.code };
    if (info.locked) setPwFor({ address: 'online', port: 0, name: info.name, ...target });
    else void connectTo('online', 0, info.name, undefined, target);
  }

  async function joinByIp() {
    const host = ip.trim();
    const p = Number(port);
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.split('.').some((x) => Number(x) > 255)) {
      setFailure({ code: 'BAD_IP', title: 'Invalid IP address', detail: 'Enter the address shown on the host’s screen, like 10.12.34.56.' });
      return;
    }
    if (!Number.isInteger(p) || p < 1 || p > 65535) {
      setFailure({ code: 'BAD_PORT', title: 'Invalid port', detail: `The default port is ${DEFAULT_PORT}.` });
      return;
    }
    setBusy('ip');
    setFailure(null);
    const r = await api.net.probe(host, p, false);
    setBusy(null);
    if (!r.ok) {
      setFailure({ code: r.kind, title: r.explain?.title ?? 'Could not connect', detail: r.explain?.detail ?? r.message, isolation: r.explain?.isolation, retry: () => void joinByIp() });
      return;
    }
    // try open join first; the server tells us if a password is needed
    void connectTo(host, p, r.name);
  }

  return (
    <Page>
      <PageHeader eyebrow="Join" title="Join a watch room" subtitle="Enter the room code from the host: it works for online rooms and rooms on your Wi-Fi. Rooms on your Wi-Fi also appear below automatically." />

      <AnimatePresence>
        {failure && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="mb-5">
            <ErrorPanel title={failure.title} detail={failure.detail} onRetry={failure.retry}>
              {failure.isolation && (
                <Button size="sm" variant="ghost" icon={<ShieldAlert className="size-3.5" />} onClick={() => go('about')}>
                  Run network diagnostics
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setFailure(null)}>
                Dismiss
              </Button>
            </ErrorPanel>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="grid grid-cols-[1.4fr_1fr] gap-5">
        <Card className="p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-white">
              <Radar className={cx('size-4 text-cyan', scanning && 'animate-pulse')} /> Nearby rooms
            </div>
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cx('size-3.5', scanning && 'animate-spin')} />} onClick={refresh} disabled={!settings.lanDiscovery}>
              Refresh
            </Button>
          </div>
          {!settings.lanDiscovery && <div className="rounded-xl bg-white/[0.03] p-4 text-[13px] text-mute">LAN discovery is turned off in Settings → Network. Use a room code or IP instead.</div>}
          <div className="space-y-2">
            {rooms.map((r) => (
              <motion.button
                layout
                key={r.key}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                onClick={() => void joinDiscovered(r)}
                disabled={!!busy}
                className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-white/[0.025] p-4 text-left transition hover:border-violet/40 hover:bg-violet/[0.06]"
              >
                <div className="grid size-11 place-items-center rounded-xl bg-violet/15 text-[13px] font-semibold text-violet-soft">{r.hostName.slice(0, 1).toUpperCase()}</div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 truncate text-[14.5px] font-medium text-white">
                    {r.name} {r.locked && <Lock className="size-3.5 text-mute" />}
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-mute">
                    Host: {r.hostName} · <span className="font-mono">{r.code}</span>
                  </div>
                </div>
                <Pill tone={r.participants >= r.max ? 'bad' : 'good'}>
                  <Users className="size-3" /> {r.participants}/{r.max}
                </Pill>
                {busy === r.key ? <RefreshCw className="size-4 animate-spin text-violet-soft" /> : <ArrowRight className="size-4 text-mute group-hover:text-white" />}
              </motion.button>
            ))}
            {settings.lanDiscovery && rooms.length === 0 && (
              <div className="flex flex-col items-center rounded-2xl border border-dashed border-line-strong py-10 text-center">
                <Radar className={cx('size-8 text-violet-soft/70', scanning && 'animate-pulse')} />
                <div className="mt-3 text-[14px] text-white">{scanning ? 'Looking for rooms on your Wi-Fi…' : 'No rooms found yet'}</div>
                <div className="mt-1 max-w-sm text-[12.5px] text-mute">{scanning ? 'This takes a few seconds.' : 'Ask the host to create a room. Some campus networks block discovery — a room code or IP still works if direct connections are allowed.'}</div>
              </div>
            )}
          </div>
        </Card>

        <div className="space-y-5">
          <Card className="p-6">
            <div className="mb-4 flex items-center gap-2 text-[14px] font-semibold text-white">
              <Hash className="size-4 text-violet-soft" /> Room code
            </div>
            <div className="flex gap-2">
              <Input value={code} onChange={(e) => setCode(normalizeRoomCode(e.target.value))} onKeyDown={(e) => e.key === 'Enter' && void joinByCode()} placeholder="K7QF2M" className="font-mono text-[16px] tracking-[0.3em] uppercase" />
              <Button variant="primary" onClick={() => void joinByCode()} loading={busy === 'code'} disabled={code.length < 6}>
                Join
              </Button>
            </div>
          </Card>
          <Card className="p-6">
            <div className="mb-4 flex items-center gap-2 text-[14px] font-semibold text-white">
              <Network className="size-4 text-cyan" /> Connect by IP
            </div>
            <div className="grid grid-cols-[1fr_96px] gap-2">
              <Input value={ip} onChange={(e) => setIp(e.target.value.replace(/[^\d.]/g, ''))} placeholder="10.12.34.56" className="font-mono" />
              <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} className="font-mono" aria-label="Port" />
            </div>
            <Button className="mt-3 w-full" onClick={() => void joinByIp()} loading={busy === 'ip'} disabled={!ip}>
              Connect
            </Button>
          </Card>
        </div>
      </div>

      <AnimatePresence>
        {pwFor && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm" onClick={() => setPwFor(null)}>
            <motion.div initial={{ scale: 0.96, y: 8 }} animate={{ scale: 1, y: 0 }} className="w-[400px] rounded-3xl border border-line-strong bg-panel p-7 shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <Lock className="size-6 text-violet-soft" />
              <div className="mt-3 text-[17px] font-semibold text-white">“{pwFor.name}” is password protected</div>
              <div className="mt-1 text-[13px] text-mute">Enter the password the host gave you.</div>
              <Field label="Password">
                <Input autoFocus type="password" value={password} onChange={(e) => { setPassword(e.target.value); setPwError(false); }} onKeyDown={(e) => e.key === 'Enter' && void connectTo(pwFor.address, pwFor.port, pwFor.name, password, pwFor.wsUrl ? { wsUrl: pwFor.wsUrl, code: pwFor.code! } : undefined)} className="mt-1" />
              </Field>
              {pwError && <div className="mt-2 text-[12.5px] text-bad">Incorrect password. Ask the host and try again.</div>}
              <div className="mt-5 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setPwFor(null)}>
                  Cancel
                </Button>
                <Button variant="primary" loading={busy === pwFor.name} onClick={() => void connectTo(pwFor.address, pwFor.port, pwFor.name, password, pwFor.wsUrl ? { wsUrl: pwFor.wsUrl, code: pwFor.code! } : undefined)}>
                  Join room
                </Button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </Page>
  );
}
