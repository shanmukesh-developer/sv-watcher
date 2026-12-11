import { useEffect, useRef, useState } from 'react';
import { Settings2, MonitorPlay, Volume2, Network, MessageSquare, Mic, Square, FolderSearch, CheckCircle2, AlertTriangle, RotateCcw } from 'lucide-react';
import { Page } from '../components/Shell';
import { Avatar, Button, Card, Input, PageHeader, Row, Select, Slider, Toggle, Pill, cx } from '../components/ui';
import { useApp, DEFAULT_SETTINGS, type SettingsTab, type Settings } from '../stores/app';
import { applyVoiceSettings } from '../stores/session';
import { api, errMsg } from '../lib/api';

const TABS: { id: SettingsTab; label: string; icon: typeof Settings2 }[] = [
  { id: 'general', label: 'General', icon: Settings2 },
  { id: 'video', label: 'Video', icon: MonitorPlay },
  { id: 'audio', label: 'Audio', icon: Volume2 },
  { id: 'network', label: 'Network', icon: Network },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
];

export function SettingsPage() {
  const tab = useApp((s) => s.settingsTab);
  const go = useApp((s) => s.go);
  return (
    <Page>
      <PageHeader eyebrow="Preferences" title="Settings" />
      <div className="grid grid-cols-[200px_1fr] gap-6">
        <nav className="space-y-1">
          {TABS.map((t) => (
            <button key={t.id} onClick={() => go('settings', t.id)} className={cx('flex h-10 w-full items-center gap-3 rounded-xl px-3 text-[13.5px] transition', tab === t.id ? 'bg-white/[0.07] text-white' : 'text-mute hover:text-white')}>
              <t.icon className={cx('size-4', tab === t.id && 'text-violet-soft')} /> {t.label}
            </button>
          ))}
        </nav>
        <div>
          {tab === 'general' && <General />}
          {tab === 'video' && <Video />}
          {tab === 'audio' && <Audio />}
          {tab === 'network' && <NetworkTab />}
          {tab === 'chat' && <Chat />}
        </div>
      </div>
    </Page>
  );
}

function useS() {
  const settings = useApp((s) => s.settings);
  const set = useApp((s) => s.set);
  const update = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    set(k, v);
    applyVoiceSettings();
  };
  return [settings, update] as const;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card className="mb-5 px-6 py-3">
      <div className="pt-2 pb-1 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">{title}</div>
      <div className="divide-y divide-line">{children}</div>
    </Card>
  );
}

const AVATARS = ['🎬', '🍿', '🎧', '🦊', '🐼', '🐯', '🦉', '🐧', '🌙', '⚡', '🎮', '🌸'];

function General() {
  const [s, set] = useS();
  const profile = useApp((x) => x.profile)!;
  const setProfile = useApp((x) => x.setProfile);
  const toast = useApp((x) => x.toast);
  const [name, setName] = useState(profile.username);
  return (
    <>
      <Section title="Profile">
        <div className="flex items-center gap-4 py-4">
          <Avatar value={profile.avatar} size={48} />
          <Input value={name} maxLength={24} onChange={(e) => setName(e.target.value)} className="max-w-xs" />
          <Button size="sm" disabled={!name.trim() || name === profile.username} onClick={() => void setProfile(name.trim(), profile.avatar).then(() => toast({ kind: 'success', title: 'Name saved', detail: 'New rooms will use it.' }))}>
            Save
          </Button>
        </div>
        <div className="flex flex-wrap gap-2 py-4">
          {AVATARS.map((a) => (
            <button key={a} onClick={() => void setProfile(profile.username, a)} className={cx('grid size-10 place-items-center rounded-xl border text-[18px]', a === profile.avatar ? 'border-violet/60 bg-violet/15' : 'border-line hover:bg-white/[0.06]')}>
              {a}
            </button>
          ))}
        </div>
      </Section>
      <Section title="Appearance & startup">
        <Row label="Theme" description="Cinema uses deep charcoal panels; OLED uses true black.">
          <Select value={s.theme} onChange={(v) => set('theme', v)} options={[{ value: 'cinema', label: 'Cinema dark' }, { value: 'oled', label: 'OLED black' }]} />
        </Row>
        <Row label="Open at start" description="Which screen SV Watcher shows when it starts.">
          <Select value={s.openAtStart} onChange={(v) => set('openAtStart', v)} options={[{ value: 'home', label: 'Home' }, { value: 'join', label: 'Join room' }]} />
        </Row>
        <Toggle label="Notifications" description="Show pop-up notices for joins, requests and errors." checked={s.notifications} onChange={(v) => set('notifications', v)} />
        <Row label="Application updates" description="SV Watcher has no auto-updater. Get new versions from the GitHub Releases page; everyone in a room should use the same version.">
          <Button size="sm" variant="ghost" onClick={() => void api.openExternal('https://github.com/shanmukesh-developer/sv-watcher/releases')}>Releases</Button>
        </Row>
      </Section>
      <Section title="Privacy">
        <Row label="Clear history" description="Removes recent rooms, the library list and recent participants from this laptop. Your movie files are not touched.">
          <Button size="sm" variant="danger" onClick={() => void api.db.clearHistory().then(() => toast({ kind: 'success', title: 'History cleared' }))}>
            Clear
          </Button>
        </Row>
      </Section>
    </>
  );
}

function Video() {
  const [s, set] = useS();
  const toast = useApp((x) => x.toast);
  const [mpv, setMpv] = useState<{ path: string; version: string | null } | null | undefined>(undefined);
  const check = () => void api.mpv.available().then(setMpv);
  useEffect(check, []);
  return (
    <>
      <Section title="Playback engine">
        <Row label="Engine" description="Built-in uses Chromium's decoders (MP4/WebM, H.264, HEVC, VP9, AV1 with GPU support). MPV handles everything else: MKV/AVI, embedded subtitles, multiple audio tracks.">
          <Select value={s.engine} onChange={(v) => set('engine', v)} options={[{ value: 'html5', label: 'Built-in (Chromium)' }, { value: 'mpv', label: 'MPV (recommended for MKV)' }]} />
        </Row>
        <div className="flex items-center justify-between gap-6 py-3">
          <div className="text-[13px]">
            {mpv === undefined ? (
              <span className="text-mute">Checking for MPV…</span>
            ) : mpv ? (
              <span className="flex items-center gap-2 text-good">
                <CheckCircle2 className="size-4" /> {mpv.version ?? 'mpv found'} <span className="font-mono text-[11.5px] text-mute">{mpv.path}</span>
              </span>
            ) : (
              <span className="flex items-center gap-2 text-warn">
                <AlertTriangle className="size-4" /> MPV not found. Install it (winget install mpv) or locate mpv.exe.
              </span>
            )}
          </div>
          <Button size="sm" icon={<FolderSearch className="size-3.5" />} onClick={() => void api.mpv.pickBinary().then((r) => { if (r) toast({ kind: 'success', title: 'MPV linked', detail: r.version }); check(); }).catch((e) => toast({ kind: 'error', title: errMsg(e) }))}>
            Locate mpv.exe
          </Button>
        </div>
      </Section>
      <Section title="Decoding">
        <Toggle label="Hardware acceleration" description="Use the GPU for video decoding and drawing. Turn off only if you see a black screen or glitches. Takes effect after restarting SV Watcher." checked={s.hwAccel} onChange={(v) => set('hwAccel', v)} />
        <Row label="MPV decoding mode" description="auto-safe picks a stable hardware decoder and falls back to software automatically.">
          <Select value={s.hwdec} onChange={(v) => set('hwdec', v)} options={[{ value: 'auto-safe', label: 'Hardware (safe)' }, { value: 'auto', label: 'Hardware (any)' }, { value: 'no', label: 'Software only' }]} />
        </Row>
        <Row label="Default aspect ratio">
          <Select value={s.aspect} onChange={(v) => set('aspect', v)} options={[{ value: 'auto', label: 'Original' }, { value: '16:9', label: '16:9' }, { value: '21:9', label: '21:9' }, { value: '4:3', label: '4:3' }, { value: 'fill', label: 'Stretch' }]} />
        </Row>
        <div className="py-3 text-[12.5px] leading-relaxed text-mute">Quality: SV Watcher never transcodes or downscales. The file is decoded at its original resolution and audio is passed to Windows untouched except for volume. Rate changes used for sync keep pitch.</div>
      </Section>
    </>
  );
}

function Audio() {
  const [s, set] = useS();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const stream = useRef<MediaStream | null>(null);
  const raf = useRef(0);

  const loadDevices = () => void navigator.mediaDevices.enumerateDevices().then(setDevices);
  useEffect(() => {
    loadDevices();
    navigator.mediaDevices.addEventListener('devicechange', loadDevices);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', loadDevices);
      stopTest();
    };
  }, []);

  const stopTest = () => {
    cancelAnimationFrame(raf.current);
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setTesting(false);
    setLevel(0);
  };
  const startTest = async () => {
    try {
      const st = await navigator.mediaDevices.getUserMedia({ audio: { deviceId: s.micId ? { exact: s.micId } : undefined, echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl } });
      stream.current = st;
      loadDevices(); // labels become available after permission
      const ctx = new AudioContext();
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      ctx.createMediaStreamSource(st).connect(an);
      const buf = new Float32Array(an.fftSize);
      const loop = () => {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (const x of buf) sum += x * x;
        setLevel(Math.min(1, Math.sqrt(sum / buf.length) * 6));
        raf.current = requestAnimationFrame(loop);
      };
      loop();
      setTesting(true);
    } catch (e) {
      useApp.getState().toast({ kind: 'error', title: 'Microphone unavailable', detail: (e as DOMException).name === 'NotAllowedError' ? 'Microphone permission denied. Check Windows Settings → Privacy & security → Microphone.' : 'Could not open that microphone.' });
    }
  };

  const mics = devices.filter((d) => d.kind === 'audioinput');
  const speakers = devices.filter((d) => d.kind === 'audiooutput');
  const threshold = 0.05 + (1 - s.sensitivity) * 0.25;

  return (
    <>
      <Section title="Devices">
        <Row label="Microphone">
          <Select className="w-72" value={s.micId} onChange={(v) => set('micId', v)} options={[{ value: '', label: 'Windows default' }, ...mics.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => ({ value: d.deviceId, label: d.label || `Microphone ${i + 1}` }))]} />
        </Row>
        <Row label="Speaker / headphones" description="Used for voice chat. Movie audio follows the Windows default output.">
          <Select className="w-72" value={s.speakerId} onChange={(v) => set('speakerId', v)} options={[{ value: '', label: 'Windows default' }, ...speakers.filter((d) => d.deviceId !== 'default' && d.deviceId !== 'communications').map((d, i) => ({ value: d.deviceId, label: d.label || `Speaker ${i + 1}` }))]} />
        </Row>
        <div className="flex items-center gap-4 py-4">
          <Button size="sm" icon={testing ? <Square className="size-3.5" /> : <Mic className="size-3.5" />} onClick={() => (testing ? stopTest() : void startTest())}>
            {testing ? 'Stop test' : 'Test microphone'}
          </Button>
          <div className="relative h-2.5 flex-1 overflow-hidden rounded-full bg-white/10">
            <div className={cx('h-full rounded-full transition-[width] duration-75', level > threshold ? 'bg-good' : 'bg-violet-soft/70')} style={{ width: `${level * 100}%` }} />
            <div className="absolute inset-y-0 w-0.5 bg-warn" style={{ left: `${threshold * 100}%` }} title="Speaking threshold" />
          </div>
          {testing && <Pill tone="bad">Mic active</Pill>}
        </div>
      </Section>
      <Section title="Voice processing">
        <Toggle label="Echo cancellation" description="Stops friends hearing themselves (and the movie) through your mic. Headphones still give the best result." checked={s.echoCancellation} onChange={(v) => set('echoCancellation', v)} />
        <Toggle label="Noise suppression" description="Reduces fans, typing and room noise." checked={s.noiseSuppression} onChange={(v) => set('noiseSuppression', v)} />
        <Toggle label="Automatic gain control" description="Keeps your voice at a steady level." checked={s.autoGainControl} onChange={(v) => set('autoGainControl', v)} />
        <Row label="Microphone sensitivity" description="Higher = quieter sounds count as speaking (for the speaking indicator).">
          <div className="w-56">
            <Slider label="Sensitivity" value={s.sensitivity} min={0} max={1} step={0.05} onChange={(v) => set('sensitivity', v)} />
          </div>
        </Row>
        <Toggle label="Push-to-talk" description="Only send your voice while holding the key below." checked={s.pushToTalk} onChange={(v) => set('pushToTalk', v)} />
        <Row label="Push-to-talk key">
          <KeyCapture value={s.pttKey} onChange={(v) => set('pttKey', v)} />
        </Row>
      </Section>
      <Section title="Levels">
        <Row label="Voice volume">
          <div className="w-56"><Slider label="Voice volume" value={s.voiceVolume} min={0} max={1} step={0.05} onChange={(v) => set('voiceVolume', v)} /></div>
        </Row>
        <Row label="Movie volume">
          <div className="w-56"><Slider label="Movie volume" value={s.movieVolume} min={0} max={1} step={0.05} onChange={(v) => set('movieVolume', v)} /></div>
        </Row>
        <Row label={`Movie audio delay: ${s.audioDelay} ms`} description="Fixes lip-sync on Bluetooth headphones (MPV engine).">
          <div className="w-56"><Slider label="Audio delay" value={s.audioDelay} min={-500} max={500} step={10} onChange={(v) => set('audioDelay', v)} /></div>
        </Row>
      </Section>
    </>
  );
}

function KeyCapture({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [listening, setListening] = useState(false);
  return (
    <button
      onClick={() => setListening(true)}
      onKeyDown={(e) => {
        if (!listening) return;
        e.preventDefault();
        if (e.code !== 'Escape') onChange(e.code);
        setListening(false);
      }}
      onBlur={() => setListening(false)}
      className={cx('h-9 min-w-24 rounded-lg border px-3 font-mono text-[12.5px]', listening ? 'border-violet bg-violet/15 text-violet-soft' : 'border-line-strong bg-white/[0.05] text-white')}
    >
      {listening ? 'Press a key…' : value.replace(/^Key/, '').replace(/^Digit/, '')}
    </button>
  );
}

function OnlineSection() {
  const [s, set] = useS();
  const [server, setServer] = useState(s.onlineServer);
  const [turn, setTurn] = useState({ url: s.turnUrl, user: s.turnUser, pass: s.turnPass });
  const [check, setCheck] = useState<string | null>(null);
  const test = async () => {
    setCheck('Checking… (a sleeping free server can take up to a minute)');
    try {
      const r = await api.online.ping(server);
      setCheck(r.ok ? `Online server is reachable (${r.ms} ms).` : 'The online server answered with an error.');
    } catch (e) {
      setCheck(errMsg(e));
    }
  };
  return (
    <Section title="Online rooms">
      <Row label="Online server" description="Relays play, pause, chat and voice setup for friends on different networks. Movie files never go through it.">
        <div className="flex gap-2">
          <Input value={server} onChange={(e) => setServer(e.target.value)} className="h-9 w-72 font-mono text-[12.5px]" />
          <Button size="sm" disabled={server === s.onlineServer} onClick={() => set('onlineServer', server.trim())}>
            Save
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void test()}>
            Test
          </Button>
        </div>
      </Row>
      {check && <div className="pb-3 text-[12.5px] text-soft">{check}</div>}
      <Row label="TURN server (optional)" description="Only needed if voice will not connect on a strict network. Leave empty to use free public STUN only.">
        <div className="grid w-72 gap-2">
          <Input value={turn.url} placeholder="turn:turn.example.com:3478" onChange={(e) => setTurn({ ...turn, url: e.target.value })} className="h-9 font-mono text-[12.5px]" />
          <div className="grid grid-cols-2 gap-2">
            <Input value={turn.user} placeholder="Username" onChange={(e) => setTurn({ ...turn, user: e.target.value })} className="h-9 text-[12.5px]" />
            <Input type="password" value={turn.pass} placeholder="Password" onChange={(e) => setTurn({ ...turn, pass: e.target.value })} className="h-9 text-[12.5px]" />
          </div>
          <Button
            size="sm"
            disabled={turn.url === s.turnUrl && turn.user === s.turnUser && turn.pass === s.turnPass}
            onClick={() => {
              set('turnUrl', turn.url.trim());
              set('turnUser', turn.user);
              set('turnPass', turn.pass);
            }}
          >
            Save TURN
          </Button>
        </div>
      </Row>
    </Section>
  );
}

function NetworkTab() {
  const [s, set] = useS();
  const go = useApp((x) => x.go);
  const [port, setPort] = useState(String(s.port));
  return (
    <>
      <Section title="Local network">
        <Toggle label="LAN discovery (mDNS)" description="Announce your rooms and find others automatically on this Wi-Fi. If off, people join with your IP address." checked={s.lanDiscovery} onChange={(v) => set('lanDiscovery', v)} />
        <Row label="Room port" description="TCP port your room listens on. If it is busy the next free one is used. Default 47820.">
          <div className="flex gap-2">
            <Input value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} className="h-9 w-24 font-mono" />
            <Button size="sm" disabled={Number(port) < 1024 || Number(port) > 65000 || Number(port) === s.port} onClick={() => set('port', Number(port))}>
              Save
            </Button>
          </div>
        </Row>
        <Row label="Connection diagnostics" description="Check your network, the room port and reachability between laptops.">
          <Button size="sm" onClick={() => go('about')}>Open diagnostics</Button>
        </Row>
        <div className="py-3 text-[12.5px] leading-relaxed text-mute">Same-Wi-Fi rooms never use an internet server. If your Wi-Fi blocks device-to-device traffic (client isolation), use an online room instead.</div>
      </Section>
      <OnlineSection />
      <Section title="Sync tuning (advanced)">
        <Row label={`No correction below ${s.driftDeadband} ms`}>
          <div className="w-56"><Slider label="Deadband" value={s.driftDeadband} min={10} max={100} step={5} onChange={(v) => set('driftDeadband', Math.min(v, s.driftSubtle - 10))} /></div>
        </Row>
        <Row label={`Gentle speed change up to ${s.driftSubtle} ms`}>
          <div className="w-56"><Slider label="Subtle" value={s.driftSubtle} min={60} max={250} step={10} onChange={(v) => set('driftSubtle', Math.max(s.driftDeadband + 10, Math.min(v, s.driftStrong - 20)))} /></div>
        </Row>
        <Row label={`Seek when more than ${s.driftStrong} ms off`}>
          <div className="w-56"><Slider label="Seek threshold" value={s.driftStrong} min={150} max={1000} step={25} onChange={(v) => set('driftStrong', Math.max(s.driftSubtle + 20, v))} /></div>
        </Row>
        <div className="py-3">
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3.5" />} onClick={() => { set('driftDeadband', DEFAULT_SETTINGS.driftDeadband); set('driftSubtle', DEFAULT_SETTINGS.driftSubtle); set('driftStrong', DEFAULT_SETTINGS.driftStrong); }}>
            Reset to defaults
          </Button>
        </div>
      </Section>
    </>
  );
}

function Chat() {
  const [s, set] = useS();
  return (
    <Section title="Chat">
      <Toggle label="Message notifications" description="Unread badge on the Watch party tab while you browse other screens." checked={s.notifications} onChange={(v) => set('notifications', v)} />
      <Toggle label="Message sounds" description="A soft chime when someone sends a message." checked={s.messageSounds} onChange={(v) => set('messageSounds', v)} />
      <Toggle label="Show reactions" description="Floating emoji reactions over the movie." checked={s.reactions} onChange={(v) => set('reactions', v)} />
    </Section>
  );
}
