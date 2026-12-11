import { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { ArrowRight } from 'lucide-react';
import { useApp } from '../stores/app';
import { Avatar, Button, Input, Logo, cx } from '../components/ui';

const AVATARS = ['🎬', '🍿', '🎧', '🦊', '🐼', '🐯', '🦉', '🐧', '🌙', '⚡', '🎮', '🌸'];

export function Splash({ ready, needsProfile, onDone }: { ready: boolean; needsProfile: boolean; onDone: () => void }) {
  const [intro, setIntro] = useState(true);
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState(AVATARS[0]);
  const [saving, setSaving] = useState(false);
  const setProfile = useApp((s) => s.setProfile);

  useEffect(() => {
    const t = setTimeout(() => setIntro(false), 1300);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => {
    if (ready && !needsProfile && !intro) onDone();
  }, [ready, needsProfile, intro, onDone]);

  const save = async () => {
    const n = name.trim();
    if (!n) return;
    setSaving(true);
    await setProfile(n.slice(0, 24), avatar);
    onDone();
  };

  return (
    <div className="ambient drag relative flex h-full items-center justify-center overflow-hidden">
      <div className="relative flex flex-col items-center">
        <motion.div initial={{ opacity: 0, scale: 0.85 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.7, ease: [0.2, 0.8, 0.2, 1] }}>
          <div className="relative">
            <div className="absolute inset-0 -z-10 rounded-full bg-violet/30 blur-3xl" />
            <Logo size={84} />
          </div>
        </motion.div>
        <motion.h1 initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25, duration: 0.6 }} className="mt-7 font-display text-[40px] font-semibold tracking-[0.32em] text-white">
          SV WATCHER
        </motion.h1>
        <motion.p initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 0.55, duration: 0.6 }} className="mt-2 text-[15px] tracking-wide text-soft">
          Watch Together. Feel Together.
        </motion.p>

        {needsProfile && !intro && (
          <motion.div initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} className="no-drag mt-12 w-[420px] rounded-3xl glass hairline p-7">
            <div className="text-[16px] font-semibold text-white">Welcome! What should friends call you?</div>
            <p className="mt-1 text-[13px] text-mute">This name is shown to people in your rooms. It stays on this laptop.</p>
            <div className="mt-5 flex items-center gap-3">
              <Avatar value={avatar} size={46} />
              <Input autoFocus placeholder="Your name" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
            </div>
            <div className="mt-4 grid grid-cols-6 gap-2">
              {AVATARS.map((a) => (
                <button key={a} onClick={() => setAvatar(a)} className={cx('grid h-11 place-items-center rounded-xl border text-[20px] transition', a === avatar ? 'border-violet/60 bg-violet/15' : 'border-line bg-white/[0.03] hover:bg-white/[0.07]')}>
                  {a}
                </button>
              ))}
            </div>
            <Button variant="primary" size="lg" className="mt-6 w-full" disabled={!name.trim()} loading={saving} onClick={() => void save()} icon={<ArrowRight className="size-4" />}>
              Get started
            </Button>
          </motion.div>
        )}
      </div>
    </div>
  );
}
