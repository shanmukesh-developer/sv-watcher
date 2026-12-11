import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { PlusCircle, LogIn, Wifi, WifiOff, Mic, MicOff, Film, Clock, ArrowUpRight, Radio } from 'lucide-react';
import { Page } from '../components/Shell';
import { Card, Pill, Logo, cx } from '../components/ui';
import { useApp } from '../stores/app';
import { useSession } from '../stores/session';
import { api, type LanAddress } from '../lib/api';
import { formatTime } from '../../shared/sync';

function ago(ts: number) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

export function HomePage() {
  const go = useApp((s) => s.go);
  const profile = useApp((s) => s.profile);
  const version = useApp((s) => s.version);
  const room = useSession((s) => s.room);
  const [lan, setLan] = useState<LanAddress[] | null>(null);
  const [mics, setMics] = useState<number | null>(null);
  const [rooms, setRooms] = useState<Awaited<ReturnType<typeof api.db.recentRooms>>>([]);
  const [media, setMedia] = useState<Awaited<ReturnType<typeof api.db.recentMedia>>>([]);

  useEffect(() => {
    void api.app.info().then((i) => setLan(i.lan));
    void api.db.recentRooms().then(setRooms);
    void api.db.recentMedia().then(setMedia);
    void navigator.mediaDevices.enumerateDevices().then((d) => setMics(d.filter((x) => x.kind === 'audioinput').length));
  }, []);

  const hour = new Date().getHours();
  const greet = hour < 5 ? 'Up late' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  return (
    <Page>
      <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="relative mb-8 overflow-hidden rounded-3xl border border-line bg-gradient-to-br from-[#16122a] via-[#0e0d16] to-[#0a0a0e] p-9">
        <div className="pointer-events-none absolute -top-24 -right-10 size-[420px] rounded-full bg-violet/20 blur-[90px]" />
        <div className="pointer-events-none absolute -bottom-32 left-1/3 size-[300px] rounded-full bg-cyan/10 blur-[90px]" />
        <div className="relative flex items-center gap-6">
          <Logo size={60} />
          <div>
            <div className="text-[13px] text-soft">
              {greet}, {profile?.username}
            </div>
            <div className="mt-1 font-display text-[34px] font-semibold tracking-[0.18em] text-white">SV WATCHER</div>
            <div className="mt-0.5 text-[14px] text-violet-soft/90">Watch Together. Feel Together.</div>
          </div>
        </div>
        {room && (
          <button onClick={() => go('watch')} className="relative mt-7 flex items-center gap-3 rounded-2xl border border-good/25 bg-good/[0.07] px-4 py-3 text-left transition hover:bg-good/[0.12]">
            <Radio className="size-4 text-good" />
            <span className="text-[13.5px] text-white">
              You are in <b>{room.name}</b>
            </span>
            <span className="text-[13px] text-good">Return to the watch party →</span>
          </button>
        )}
      </motion.div>

      <div className="grid grid-cols-2 gap-5">
        <ActionCard icon={<PlusCircle className="size-6" />} title="Create room" text="Host a private watch party on this Wi-Fi. Friends find it automatically." onClick={() => go('create')} accent />
        <ActionCard icon={<LogIn className="size-6" />} title="Join room" text="Find rooms near you, or enter a room code or the host's IP address." onClick={() => go('join')} />
      </div>

      <div className="mt-5 grid grid-cols-3 gap-5">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">Network</div>
          {lan === null ? (
            <div className="text-[13px] text-mute">Checking…</div>
          ) : lan.length ? (
            <div className="flex items-start gap-3">
              <Wifi className="mt-0.5 size-5 text-good" />
              <div>
                <div className="text-[14px] text-white">Connected to a local network</div>
                <div className="mt-0.5 font-mono text-[12.5px] text-soft selectable">{lan[0].address}</div>
                <div className="text-[12px] text-mute">{lan[0].name}</div>
              </div>
            </div>
          ) : (
            <div className="flex items-start gap-3">
              <WifiOff className="mt-0.5 size-5 text-bad" />
              <div>
                <div className="text-[14px] text-white">No network</div>
                <div className="text-[12.5px] text-mute">Connect to Wi-Fi to host or join rooms.</div>
              </div>
            </div>
          )}
        </Card>
        <Card className="p-5">
          <div className="mb-3 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">Audio devices</div>
          <div className="flex items-start gap-3">
            {mics ? <Mic className="mt-0.5 size-5 text-good" /> : <MicOff className="mt-0.5 size-5 text-warn" />}
            <div>
              <div className="text-[14px] text-white">{mics === null ? 'Checking…' : mics ? `${mics} microphone${mics > 1 ? 's' : ''} found` : 'No microphone found'}</div>
              <button onClick={() => go('settings', 'audio')} className="mt-0.5 text-[12.5px] text-violet-soft hover:underline">
                Audio settings
              </button>
            </div>
          </div>
        </Card>
        <Card className="p-5">
          <div className="mb-3 text-[12px] font-semibold uppercase tracking-[0.14em] text-mute">App</div>
          <div className="text-[14px] text-white">Version {version}</div>
          <div className="mt-0.5 text-[12.5px] text-mute">LAN only · no cloud servers</div>
          <button onClick={() => go('about')} className="mt-0.5 text-[12.5px] text-violet-soft hover:underline">
            Diagnostics
          </button>
        </Card>
      </div>

      <div className="mt-8 grid grid-cols-2 gap-5">
        <section>
          <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.14em] text-mute">Recent rooms</h2>
          <Card className="divide-y divide-line">
            {rooms.length === 0 && <div className="p-5 text-[13px] text-mute">Rooms you join show up here.</div>}
            {rooms.slice(0, 5).map((r) => (
              <button key={r.id} onClick={() => go('join')} className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-white/[0.03]">
                <div className="min-w-0">
                  <div className="truncate text-[14px] text-white">{r.room_name}</div>
                  <div className="text-[12px] text-mute">
                    hosted by {r.host_name} · {ago(r.last_joined)}
                  </div>
                </div>
                <Pill>{r.code}</Pill>
              </button>
            ))}
          </Card>
        </section>
        <section>
          <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.14em] text-mute">Recently played</h2>
          <Card className="divide-y divide-line">
            {media.length === 0 && <div className="p-5 text-[13px] text-mute">Movies you open show up here. Files never leave your laptop.</div>}
            {media.slice(0, 5).map((m) => (
              <button key={m.id} onClick={() => go('library')} className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-white/[0.03]">
                <Film className="size-4 shrink-0 text-violet-soft" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] text-white">{m.file_name}</div>
                  <div className="flex items-center gap-1 text-[12px] text-mute">
                    <Clock className="size-3" /> {m.duration ? formatTime(m.duration) : '—'} · {ago(m.last_played)}
                  </div>
                </div>
              </button>
            ))}
          </Card>
        </section>
      </div>
    </Page>
  );
}

function ActionCard({ icon, title, text, onClick, accent }: { icon: React.ReactNode; title: string; text: string; onClick: () => void; accent?: boolean }) {
  return (
    <motion.button
      whileHover={{ y: -2 }}
      transition={{ type: 'spring', stiffness: 400, damping: 30 }}
      onClick={onClick}
      className={cx(
        'group relative overflow-hidden rounded-2xl border p-6 text-left transition-colors',
        accent ? 'border-violet/30 bg-gradient-to-br from-violet/[0.16] to-violet/[0.03] hover:border-violet/50' : 'border-line bg-white/[0.025] hover:border-line-strong hover:bg-white/[0.04]',
      )}
    >
      <div className="flex items-start justify-between">
        <div className={cx('grid size-12 place-items-center rounded-2xl', accent ? 'bg-violet/25 text-violet-soft' : 'bg-white/[0.06] text-cyan')}>{icon}</div>
        <ArrowUpRight className="size-5 text-mute transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-white" />
      </div>
      <div className="mt-5 text-[18px] font-semibold text-white">{title}</div>
      <div className="mt-1 text-[13.5px] leading-relaxed text-mute">{text}</div>
    </motion.button>
  );
}
