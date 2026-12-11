import type { ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Home, PlusCircle, LogIn, Clapperboard, Library, Users, Settings, Activity, CheckCircle2, AlertCircle, Info, X, Radio } from 'lucide-react';
import { useApp, type Route } from '../stores/app';
import { useSession } from '../stores/session';
import { Avatar, Logo, cx } from './ui';

const NAV: { route: Route; label: string; icon: typeof Home }[] = [
  { route: 'home', label: 'Home', icon: Home },
  { route: 'create', label: 'Create room', icon: PlusCircle },
  { route: 'join', label: 'Join room', icon: LogIn },
  { route: 'watch', label: 'Watch party', icon: Clapperboard },
  { route: 'library', label: 'Library', icon: Library },
  { route: 'friends', label: 'Friends', icon: Users },
];
const NAV2: { route: Route; label: string; icon: typeof Home }[] = [
  { route: 'settings', label: 'Settings', icon: Settings },
  { route: 'about', label: 'Diagnostics', icon: Activity },
];

export function TitleBar({ hidden }: { hidden?: boolean }) {
  const room = useSession((s) => s.room);
  const status = useSession((s) => s.status);
  if (hidden) return null;
  return (
    <div className="drag relative z-30 flex h-10 shrink-0 items-center gap-3 border-b border-line bg-ink pl-4 pr-[150px]">
      <Logo size={18} />
      <span className="text-[12px] font-semibold tracking-[0.2em] text-white/80">SV WATCHER</span>
      {room && (
        <span className="ml-3 flex items-center gap-2 text-[12px] text-mute">
          <span className={cx('size-1.5 rounded-full', status === 'connected' ? 'bg-good' : status === 'reconnecting' ? 'bg-warn animate-pulse' : 'bg-bad')} />
          {room.name} · <span className="font-mono tracking-wider text-soft">{room.code}</span>
        </span>
      )}
    </div>
  );
}

export function Sidebar() {
  const route = useApp((s) => s.route);
  const go = useApp((s) => s.go);
  const profile = useApp((s) => s.profile);
  const inRoom = useSession((s) => !!s.room);
  const unread = useSession((s) => s.unread);
  const item = (n: (typeof NAV)[number]) => {
    const active = route === n.route;
    const Icon = n.icon;
    return (
      <button
        key={n.route}
        onClick={() => go(n.route)}
        className={cx(
          'no-drag group relative flex h-10 w-full items-center gap-3 rounded-xl px-3 text-[13.5px] transition-colors',
          active ? 'text-white' : 'text-mute hover:bg-white/[0.04] hover:text-white',
        )}
      >
        {active && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-xl border border-violet/25 bg-gradient-to-r from-violet/20 to-violet/5" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
        <Icon className={cx('relative size-[18px]', active ? 'text-violet-soft' : '')} strokeWidth={1.8} />
        <span className="relative">{n.label}</span>
        {n.route === 'watch' && inRoom && (
          <span className="relative ml-auto flex items-center gap-1.5">
            {unread > 0 && route !== 'watch' && <span className="rounded-full bg-violet px-1.5 text-[10.5px] font-semibold text-white">{unread}</span>}
            <Radio className="size-3.5 text-good" />
          </span>
        )}
      </button>
    );
  };
  return (
    <aside className="relative z-20 flex w-[232px] shrink-0 flex-col border-r border-line bg-base/80 px-3 py-4">
      <nav className="space-y-1">{NAV.map(item)}</nav>
      <div className="my-4 h-px bg-line" />
      <nav className="space-y-1">{NAV2.map(item)}</nav>
      <div className="mt-auto">
        {profile && (
          <button onClick={() => go('settings', 'general')} className="no-drag flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-white/[0.04]">
            <Avatar value={profile.avatar} size={34} />
            <div className="min-w-0">
              <div className="truncate text-[13.5px] font-medium text-white">{profile.username}</div>
              <div className="text-[11.5px] text-mute">Edit profile</div>
            </div>
          </button>
        )}
      </div>
    </aside>
  );
}

export function Toasts() {
  const toasts = useApp((s) => s.toasts);
  const dismiss = useApp((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed right-5 bottom-5 z-[100] flex w-[360px] flex-col gap-2">
      <AnimatePresence>
        {toasts.map((t) => {
          const Icon = t.kind === 'success' ? CheckCircle2 : t.kind === 'error' ? AlertCircle : Info;
          return (
            <motion.div
              key={t.id}
              layout
              initial={{ opacity: 0, y: 12, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, x: 20 }}
              className="pointer-events-auto flex gap-3 rounded-2xl border border-line-strong bg-[#15151c]/95 p-3.5 shadow-2xl backdrop-blur-xl"
            >
              <Icon className={cx('mt-0.5 size-[18px] shrink-0', t.kind === 'success' ? 'text-good' : t.kind === 'error' ? 'text-bad' : 'text-violet-soft')} />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] font-medium text-white">{t.title}</div>
                {t.detail && <div className="mt-0.5 text-[12.5px] leading-relaxed text-mute">{t.detail}</div>}
              </div>
              <button onClick={() => dismiss(t.id)} className="text-mute hover:text-white" aria-label="Dismiss">
                <X className="size-4" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.25, ease: 'easeOut' }} className="h-full overflow-y-auto">
      <div className={cx('mx-auto px-10 py-9', wide ? 'max-w-[1400px]' : 'max-w-[1100px]')}>{children}</div>
    </motion.div>
  );
}
