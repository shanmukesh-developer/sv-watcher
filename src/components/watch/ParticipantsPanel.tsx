import { useState } from 'react';
import { Crown, MicOff, Mic, UserX, Volume2, CheckCircle2, AlertTriangle, XCircle, FileQuestion, Signal } from 'lucide-react';
import { useSession } from '../../stores/session';
import { useApp } from '../../stores/app';
import { Avatar, Pill, cx } from '../ui';
import type { Participant } from '../../../shared/protocol';

function CompatBadge({ p }: { p: Participant }) {
  switch (p.compat) {
    case 'reference':
      return <Pill tone="violet">Reference</Pill>;
    case 'matched':
      return (
        <Pill tone="good">
          <CheckCircle2 className="size-3" /> Matched
        </Pill>
      );
    case 'potential_mismatch':
      return (
        <Pill tone="warn">
          <AlertTriangle className="size-3" /> Maybe different
        </Pill>
      );
    case 'incompatible':
      return (
        <Pill tone="bad">
          <XCircle className="size-3" /> Incompatible
        </Pill>
      );
    default:
      return (
        <Pill>
          <FileQuestion className="size-3" /> No movie yet
        </Pill>
      );
  }
}

export function ParticipantsPanel() {
  const participants = useSession((s) => s.participants);
  const you = useSession((s) => s.you);
  const isHost = useSession((s) => s.isHost);
  const voice = useSession((s) => s.voice);
  const kick = useSession((s) => s.kick);
  const setPeerVolume = useSession((s) => s.setPeerVolume);
  const sensitivity = useApp((s) => s.settings.sensitivity);
  const [vols, setVols] = useState<Record<string, number>>({});
  const threshold = 0.05 + (1 - sensitivity) * 0.25;
  const list = [...participants].sort((a, b) => Number(b.isHost) - Number(a.isHost) || Number(b.connected) - Number(a.connected));

  return (
    <div className="space-y-1.5 px-3 py-3">
      {list.map((p) => {
        const level = voice.levels[p.id] ?? 0;
        const speaking = p.voice.enabled && !p.voice.muted && level > threshold;
        const peer = voice.peers[p.id];
        const q = p.sync.rttMs;
        return (
          <div key={p.id} className={cx('group rounded-xl p-2.5 transition', p.connected ? 'hover:bg-white/[0.03]' : 'opacity-45')}>
            <div className="flex items-center gap-3">
              <Avatar value={p.avatar} size={34} speaking={speaking} muted={p.voice.enabled && p.voice.muted} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-[13.5px] font-medium text-white">
                  <span className="truncate">{p.name}</span>
                  {p.id === you && <span className="text-[11px] font-normal text-mute">(you)</span>}
                  {p.isHost && <Crown className="size-3.5 shrink-0 text-warn" />}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {p.connected ? <CompatBadge p={p} /> : <Pill tone="bad">Reconnecting…</Pill>}
                </div>
              </div>
              <div className="flex flex-col items-end gap-1 text-[10.5px] text-mute">
                {p.voice.enabled ? p.voice.muted ? <MicOff className="size-3.5 text-bad" /> : <Mic className={cx('size-3.5', speaking ? 'text-good' : 'text-soft')} /> : null}
                {q !== null && (
                  <span className="flex items-center gap-0.5 font-mono" title="Network round trip to the host">
                    <Signal className={cx('size-3', q < 40 ? 'text-good' : q < 120 ? 'text-warn' : 'text-bad')} />
                    {q}ms
                  </span>
                )}
                {p.sync.driftMs !== null && <span className={cx('font-mono', Math.abs(p.sync.driftMs) < 60 ? 'text-good' : Math.abs(p.sync.driftMs) < 250 ? 'text-warn' : 'text-bad')}>Δ{p.sync.driftMs > 0 ? '+' : ''}{p.sync.driftMs}ms</span>}
              </div>
            </div>
            {p.id !== you && (peer || (isHost && !p.isHost)) && (
              <div className="mt-2 hidden items-center gap-2 pl-[46px] group-hover:flex">
                {peer && (
                  <>
                    <Volume2 className="size-3.5 text-mute" />
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={vols[p.id] ?? 1}
                      aria-label={`Volume of ${p.name}`}
                      onChange={(e) => {
                        const v = Number(e.target.value);
                        setVols({ ...vols, [p.id]: v });
                        setPeerVolume(p.id, v);
                      }}
                      className="flex-1"
                      style={{ ['--fill' as string]: `${(vols[p.id] ?? 1) * 100}%` }}
                    />
                    <span className={cx('text-[10.5px]', peer === 'connected' ? 'text-good' : 'text-warn')}>{peer}</span>
                  </>
                )}
                {isHost && !p.isHost && (
                  <button onClick={() => kick(p.id)} className="ml-auto flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-bad hover:bg-bad/10" title="Remove from room">
                    <UserX className="size-3.5" /> Remove
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
