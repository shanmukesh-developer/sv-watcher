import { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, AlertTriangle, RefreshCw, Wifi, Radar, Cpu } from 'lucide-react';
import { Page } from '../components/Shell';
import { Button, Card, Input, Logo, PageHeader, Pill, cx } from '../components/ui';
import { api, type ProbeResult } from '../lib/api';
import { useApp } from '../stores/app';
import { useSession } from '../stores/session';
import { DEFAULT_PORT, PROTOCOL_VERSION } from '../../shared/protocol';

type Diag = Awaited<ReturnType<typeof api.net.diagnostics>>;

function Check({ ok, warn, label, detail }: { ok: boolean | null; warn?: boolean; label: string; detail: string }) {
  const Icon = ok === null ? RefreshCw : ok ? CheckCircle2 : warn ? AlertTriangle : XCircle;
  return (
    <div className="flex gap-3 py-3">
      <Icon className={cx('mt-0.5 size-[18px] shrink-0', ok === null ? 'animate-spin text-mute' : ok ? 'text-good' : warn ? 'text-warn' : 'text-bad')} />
      <div>
        <div className="text-[14px] text-white">{label}</div>
        <div className="mt-0.5 text-[12.5px] leading-relaxed text-mute selectable">{detail}</div>
      </div>
    </div>
  );
}

export function AboutPage() {
  const version = useApp((s) => s.version);
  const sync = useSession((s) => s.sync);
  const room = useSession((s) => s.room);
  const [info, setInfo] = useState<Awaited<ReturnType<typeof api.app.info>> | null>(null);
  const [diag, setDiag] = useState<Diag | null>(null);
  const [running, setRunning] = useState(false);
  const [mic, setMic] = useState<boolean | null>(null);
  const [gpu, setGpu] = useState<string>('');
  const [host, setHost] = useState('');
  const [port, setPort] = useState(String(DEFAULT_PORT));
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [codecs, setCodecs] = useState<{ name: string; ok: boolean }[]>([]);

  const run = async () => {
    setRunning(true);
    setDiag(null);
    const [i, d] = await Promise.all([api.app.info(), api.net.diagnostics()]);
    setInfo(i);
    setDiag(d);
    const devs = await navigator.mediaDevices.enumerateDevices();
    setMic(devs.some((x) => x.kind === 'audioinput'));
    setRunning(false);
  };
  useEffect(() => {
    void run();
    const c = document.createElement('canvas').getContext('webgl2') as WebGL2RenderingContext | null;
    const ext = c?.getExtension('WEBGL_debug_renderer_info');
    setGpu(ext && c ? String(c.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'Unknown');
    const tests: [string, string][] = [
      ['H.264 (AVC)', 'video/mp4; codecs="avc1.640028"'],
      ['H.265 (HEVC)', 'video/mp4; codecs="hvc1.1.6.L120.90"'],
      ['VP9', 'video/webm; codecs="vp9"'],
      ['AV1', 'video/mp4; codecs="av01.0.08M.08"'],
      ['AAC', 'audio/mp4; codecs="mp4a.40.2"'],
      ['Opus', 'audio/webm; codecs="opus"'],
      ['FLAC', 'audio/flac'],
      ['MKV container', 'video/x-matroska; codecs="avc1.640028"'],
    ];
    void Promise.all(
      tests.map(async ([name, type]) => {
        try {
          const r = await navigator.mediaCapabilities.decodingInfo(type.startsWith('audio') ? { type: 'file', audio: { contentType: type, channels: '2', bitrate: 128000, samplerate: 48000 } } : { type: 'file', video: { contentType: type, width: 1920, height: 1080, bitrate: 8_000_000, framerate: 24 } });
          return { name, ok: r.supported };
        } catch {
          return { name, ok: false };
        }
      }),
    ).then(setCodecs);
  }, []);

  const doProbe = async () => {
    setProbing(true);
    setProbe(await api.net.probe(host.trim(), Number(port) || DEFAULT_PORT));
    setProbing(false);
  };

  return (
    <Page>
      <PageHeader eyebrow="About & diagnostics" title="Diagnostics" subtitle="Find out why a room won't connect, and what this laptop can play." right={<Button icon={<RefreshCw className={cx('size-4', running && 'animate-spin')} />} onClick={() => void run()}>Run again</Button>} />
      <div className="grid grid-cols-2 gap-5">
        <Card className="divide-y divide-line px-6 py-2">
          <div className="flex items-center gap-2 pt-3 pb-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">
            <Wifi className="size-4" /> Network
          </div>
          <Check ok={diag ? diag.lan.length > 0 : null} label="Local network" detail={diag ? (diag.lan.length ? diag.lan.map((l) => `${l.address} (${l.name})`).join(' · ') : 'Not connected to any network.') : 'Checking…'} />
          <Check
            ok={diag ? (diag.hosting ? diag.hosting.self.ok : !!diag.portFree) : null}
            warn
            label={diag?.hosting ? `Room server on port ${diag.hosting.port}` : `Port ${diag?.port ?? DEFAULT_PORT} available`}
            detail={diag ? (diag.hosting ? (diag.hosting.self.ok ? 'Your room server is answering.' : 'Your room server is not answering locally.') : diag.portFree ? 'Ready to host a room.' : 'Another app is using this port; the next free port will be used.') : 'Checking…'}
          />
          {diag?.hosting && (
            <Check
              ok={diag.lanSelf ? diag.lanSelf.ok : null}
              warn
              label="Reachable on your LAN address"
              detail={diag.lanSelf?.ok ? 'Other laptops should be able to connect (if Windows Firewall allowed SV Watcher).' : 'Your own LAN address did not answer. Windows Firewall may be blocking SV Watcher: open Windows Security → Firewall → Allow an app, and tick SV Watcher for Private and Public.'}
            />
          )}
          <Check ok={diag ? diag.mdnsEnabled : null} warn label="LAN discovery" detail={diag ? (diag.mdnsEnabled ? `On · ${diag.discovered} room(s) visible right now.` : 'Off in Settings → Network.') : 'Checking…'} />
          <Check ok={mic} warn label="Microphone" detail={mic === null ? 'Checking…' : mic ? 'A microphone is available for voice chat.' : 'No microphone detected. Voice chat needs one.'} />
          {room && sync && (
            <Check ok={sync.rttMs !== null && sync.rttMs < 150} warn label="Room connection" detail={`Round trip ${sync.rttMs === null ? '–' : sync.rttMs.toFixed(1)} ms · jitter ${sync.jitterMs?.toFixed(1) ?? '–'} ms · clock offset ${sync.offsetMs.toFixed(1)} ms · drift ${sync.driftMs === null ? '–' : Math.round(sync.driftMs) + ' ms'}`} />
          )}
        </Card>

        <div className="space-y-5">
          <Card className="p-6">
            <div className="mb-3 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">
              <Radar className="size-4" /> Test another laptop
            </div>
            <p className="mb-3 text-[12.5px] leading-relaxed text-mute">Ask your friend to create a room, then enter their IP. This tells apart firewall problems from Wi-Fi client isolation.</p>
            <div className="grid grid-cols-[1fr_90px_auto] gap-2">
              <Input value={host} onChange={(e) => setHost(e.target.value.replace(/[^\d.]/g, ''))} placeholder="Host IP" className="h-10 font-mono" />
              <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} className="h-10 font-mono" />
              <Button onClick={() => void doProbe()} loading={probing} disabled={!host}>
                Test
              </Button>
            </div>
            {probe && (
              <div className={cx('mt-4 rounded-xl border p-3 text-[13px]', probe.ok ? 'border-good/25 bg-good/[0.06]' : 'border-bad/25 bg-bad/[0.06]')}>
                {probe.ok ? (
                  <span className="text-good">Reached room “{probe.name}” ({probe.code}) in {probe.ms} ms. Joining should work.</span>
                ) : (
                  <>
                    <div className="font-semibold text-white">{probe.explain?.title ?? 'Failed'}</div>
                    <div className="mt-1 text-soft">{probe.explain?.detail ?? probe.message}</div>
                  </>
                )}
              </div>
            )}
          </Card>
          <Card className="p-6">
            <div className="mb-3 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">
              <Cpu className="size-4" /> Playback capability (built-in engine, 1080p)
            </div>
            <div className="text-[12.5px] text-mute">GPU: <span className="text-soft">{gpu}</span></div>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {codecs.map((c) => (
                <Pill key={c.name} tone={c.ok ? 'good' : 'neutral'}>
                  {c.ok ? <CheckCircle2 className="size-3" /> : <XCircle className="size-3" />} {c.name}
                </Pill>
              ))}
            </div>
            <div className="mt-3 text-[12px] text-mute">Formats marked off here still play with the MPV engine.</div>
          </Card>
        </div>
      </div>

      <Card className="mt-5 flex items-center gap-5 p-6">
        <Logo size={44} />
        <div className="flex-1">
          <div className="font-display text-[17px] font-semibold tracking-[0.2em] text-white">SV WATCHER</div>
          <div className="text-[12.5px] text-mute">Watch Together. Feel Together. · Version {version} · Protocol v{PROTOCOL_VERSION}</div>
        </div>
        {info && (
          <div className="text-right font-mono text-[11.5px] text-mute selectable">
            Electron {info.electron} · Chromium {info.chrome}
            <br />
            Data: {info.userData}
          </div>
        )}
      </Card>
    </Page>
  );
}
