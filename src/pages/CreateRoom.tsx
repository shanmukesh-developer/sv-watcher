import { useState } from 'react';
import { Lock, Eye, EyeOff, Mic, Users, Copy, Check, Clapperboard, Globe, Wifi } from 'lucide-react';
import { Page } from '../components/Shell';
import { Button, Card, Field, Input, PageHeader, Pill, Toggle, ErrorPanel, Avatar, cx } from '../components/ui';
import { useApp } from '../stores/app';
import { useSession } from '../stores/session';
import { errMsg } from '../lib/api';
import { DEFAULT_MAX_PARTICIPANTS } from '../../shared/protocol';

export function CreateRoomPage() {
  const profile = useApp((s) => s.profile)!;
  const go = useApp((s) => s.go);
  const toast = useApp((s) => s.toast);
  const s = useSession();
  const [name, setName] = useState(`${profile.username}'s movie night`);
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [max, setMax] = useState(DEFAULT_MAX_PARTICIPANTS);
  const [visible, setVisible] = useState(true);
  const [voice, setVoice] = useState(true);
  const [guestControl, setGuestControl] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<'online' | 'lan'>('online');

  const hosting = s.isHost && s.room && (s.hostInfo || s.online);

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      if (s.room) await s.leave();
      const opts = { name: name.trim() || 'Movie night', password: password || undefined, maxParticipants: max, voiceAllowed: voice, guestControl };
      if (mode === 'online') {
        await s.hostOnline(opts);
        toast({ kind: 'success', title: 'Online room is live', detail: 'Friends anywhere can join with the room code.' });
      } else {
        await s.host({ ...opts, visible });
        toast({ kind: 'success', title: 'Room is live', detail: 'Friends on this Wi-Fi can now find it.' });
      }
    } catch (e) {
      const m = errMsg(e);
      setError(/EADDRINUSE|EACCES/.test(m) ? 'The network port is in use or blocked. Change the port in Settings → Network and try again.' : m);
    } finally {
      setBusy(false);
    }
  };

  const invite = !hosting
    ? ''
    : s.online
      ? `Join my SV Watcher online room "${s.room!.name}"\nOpen SV Watcher → Join room → enter code: ${s.room!.code}${s.room!.locked ? '\n(Password protected - ask me for it)' : ''}\nGet the app: https://shanmukesh-developer.github.io/sv-watcher/`
      : `Join my SV Watcher room "${s.room!.name}"\nRoom code: ${s.room!.code}\nOr connect to: ${s.hostInfo!.addresses[0] ?? '?'}:${s.hostInfo!.port}${s.room!.locked ? '\n(Password protected - ask me for it)' : ''}`;
  const copy = async () => {
    await navigator.clipboard.writeText(invite);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (hosting) {
    const room = s.room!;
    const people = s.participants.filter((p) => p.connected);
    return (
      <Page>
        <PageHeader eyebrow={s.online ? 'Hosting online' : 'Hosting'} title={room.name} subtitle={s.online ? 'Your room is open on the internet. Friends on any network join with the code, then everyone picks their own copy of the movie.' : 'Your room is open. Share the code with friends on the same Wi-Fi, then pick your movie in the watch party.'} />
        <div className="grid grid-cols-[1.2fr_1fr] gap-5">
          <Card className="p-7">
            <div className="text-[12px] font-semibold uppercase tracking-[0.16em] text-mute">Room code</div>
            <div className="mt-2 font-mono text-[52px] font-semibold tracking-[0.3em] text-white selectable">{room.code}</div>
            <div className="mt-5 grid grid-cols-2 gap-4 text-[13px]">
              {s.online ? (
                <div>
                  <div className="text-mute">How friends join</div>
                  <div className="mt-0.5 text-white">Join room → enter the code. Works on any Wi-Fi or mobile data.</div>
                </div>
              ) : (
                <div>
                  <div className="text-mute">Your LAN address</div>
                  <div className="mt-0.5 font-mono text-white selectable">{s.hostInfo!.addresses.map((a) => `${a}:${s.hostInfo!.port}`).join('\n') || 'No network found'}</div>
                </div>
              )}
              <div>
                <div className="text-mute">Room</div>
                <div className="mt-0.5 flex flex-wrap gap-1.5">
                  {room.locked && (
                    <Pill tone="violet">
                      <Lock className="size-3" /> Password
                    </Pill>
                  )}
                  {s.online && (
                    <Pill tone="cyan">
                      <Globe className="size-3" /> Online
                    </Pill>
                  )}
                  <Pill>Up to {room.maxParticipants}</Pill>
                  {room.voiceAllowed && <Pill tone="cyan">Voice on</Pill>}
                </div>
              </div>
            </div>
            <div className="mt-7 flex gap-2">
              <Button variant="primary" icon={<Clapperboard className="size-4" />} onClick={() => go('watch')}>
                Open watch party
              </Button>
              <Button icon={copied ? <Check className="size-4 text-good" /> : <Copy className="size-4" />} onClick={() => void copy()}>
                {copied ? 'Copied' : 'Copy invite'}
              </Button>
              <Button variant="danger" onClick={() => void s.leave()}>
                End room
              </Button>
            </div>
          </Card>
          <Card className="p-6">
            <div className="flex items-center justify-between">
              <div className="text-[14px] font-semibold text-white">Waiting room</div>
              <Pill tone="good">
                {people.length} / {room.maxParticipants}
              </Pill>
            </div>
            <div className="mt-4 space-y-2">
              {people.map((p) => (
                <div key={p.id} className="flex items-center gap-3 rounded-xl bg-white/[0.03] p-2.5">
                  <Avatar value={p.avatar} size={32} />
                  <div className="text-[13.5px] text-white">{p.name}</div>
                  {p.isHost && <Pill tone="violet" className="ml-auto">Host</Pill>}
                </div>
              ))}
              {people.length < 2 && (
                <div className="flex items-center gap-3 rounded-xl border border-dashed border-line-strong p-3 text-[13px] text-mute">
                  <span className="relative flex size-2.5">
                    <span className="absolute inline-flex size-full animate-ping rounded-full bg-violet-soft opacity-60" />
                    <span className="relative inline-flex size-2.5 rounded-full bg-violet-soft" />
                  </span>
                  Waiting for friends to join…
                </div>
              )}
            </div>
          </Card>
        </div>
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        eyebrow="New room"
        title="Create a watch room"
        subtitle={mode === 'online' ? 'Friends on different Wi-Fi or mobile data join with a code. Only play, pause, chat and voice setup go through the server: movie files are never uploaded.' : 'Your laptop hosts the room over the local network. Nobody outside your Wi-Fi can see it, and movie files are never shared.'}
      />
      <div className="grid grid-cols-[1.3fr_1fr] gap-5">
        <Card className="space-y-5 p-7">
          <div className="grid grid-cols-2 gap-2 rounded-2xl bg-white/[0.03] p-1.5" role="radiogroup" aria-label="Where friends are">
            {(
              [
                { id: 'online', icon: <Globe className="size-4" />, title: 'Online', text: 'Different Wi-Fi or mobile data' },
                { id: 'lan', icon: <Wifi className="size-4" />, title: 'Same Wi-Fi', text: 'Everyone on one network' },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                role="radio"
                aria-checked={mode === m.id}
                onClick={() => setMode(m.id)}
                className={cx('flex items-center gap-3 rounded-xl px-4 py-3 text-left transition', mode === m.id ? 'bg-violet/20 text-white ring-1 ring-violet/50' : 'text-mute hover:bg-white/[0.04] hover:text-white')}
              >
                <span className={mode === m.id ? 'text-violet-soft' : ''}>{m.icon}</span>
                <span>
                  <span className="block text-[14px] font-medium">{m.title}</span>
                  <span className="block text-[12px] text-mute">{m.text}</span>
                </span>
              </button>
            ))}
          </div>
          <Field label="Room name">
            <Input value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Password (optional)" hint={mode === 'online' ? 'Recommended for online rooms: anyone with the code could join.' : 'Leave empty for an open room. Anyone on your Wi-Fi with the code can join.'}>
            <div className="relative">
              <Input type={showPw ? 'text' : 'password'} value={password} maxLength={64} onChange={(e) => setPassword(e.target.value)} placeholder="No password" className="pr-11" />
              <button onClick={() => setShowPw(!showPw)} className="absolute top-1/2 right-3 -translate-y-1/2 text-mute hover:text-white" aria-label="Show password">
                {showPw ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
          </Field>
          <Field label={`Maximum participants: ${max}`} hint="8 is the tested comfortable size for voice chat on typical college Wi-Fi. Up to 16 is allowed.">
            <input type="range" min={2} max={16} value={max} onChange={(e) => setMax(Number(e.target.value))} className="w-full" style={{ ['--fill' as string]: `${((max - 2) / 14) * 100}%` }} />
          </Field>
          {error && <ErrorPanel title="Could not start the room" detail={error} onRetry={() => void create()} />}
          <Button variant="primary" size="lg" className="w-full" loading={busy} onClick={() => void create()}>
            {mode === 'online' ? 'Create online room' : 'Create room'}
          </Button>
          {mode === 'online' && busy && <div className="text-center text-[12.5px] text-mute">The free online server may take up to a minute to wake up the first time.</div>}
        </Card>
        <Card className="divide-y divide-line px-6 py-2">
          <div className="flex items-center gap-3 pt-3 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">
            <Users className="size-4" /> Room options
          </div>
          {mode === 'lan' && <Toggle label="Visible on this network" description="Friends see the room in Join → Nearby rooms. Turn off to require the code or IP." checked={visible} onChange={setVisible} />}
          <Toggle label="Voice chat" description="Let people talk with push-to-talk or an open mic." checked={voice} onChange={setVoice} />
          <Toggle label="Guests can control playback" description="Off: only you can play, pause and seek. Guests can still request a jump." checked={guestControl} onChange={setGuestControl} />
          <div className="flex gap-3 py-4 text-[12.5px] leading-relaxed text-mute">
            <Mic className="size-4 shrink-0 text-cyan" />
            The microphone is only used while you switch voice on in the room.
          </div>
        </Card>
      </div>
    </Page>
  );
}
