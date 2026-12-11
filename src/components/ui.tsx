import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { AlertTriangle, RotateCw } from 'lucide-react';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

type Variant = 'primary' | 'ghost' | 'subtle' | 'danger';
export const Button = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' | 'lg'; icon?: ReactNode; loading?: boolean }>(
  function Button({ variant = 'subtle', size = 'md', icon, loading, className, children, disabled, ...rest }, ref) {
    const base = 'no-drag inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 outline-none focus-visible:ring-2 focus-visible:ring-violet-soft/60 disabled:opacity-40 disabled:pointer-events-none select-none';
    const sizes = { sm: 'h-8 px-3 text-[13px]', md: 'h-10 px-4 text-sm', lg: 'h-12 px-6 text-[15px]' };
    const variants: Record<Variant, string> = {
      primary: 'text-white bg-gradient-to-b from-violet to-violet-deep shadow-[0_8px_24px_-8px_rgb(139_92_246/0.6),inset_0_1px_0_rgb(255_255_255/0.18)] hover:brightness-110 active:brightness-95',
      ghost: 'text-soft hover:text-white hover:bg-white/[0.06]',
      subtle: 'text-white/90 bg-white/[0.06] border border-line hover:bg-white/[0.1] hover:border-line-strong',
      danger: 'text-bad bg-bad/10 border border-bad/20 hover:bg-bad/20',
    };
    return (
      <button ref={ref} className={cx(base, sizes[size], variants[variant], className)} disabled={disabled || loading} {...rest}>
        {loading ? <RotateCw className="size-4 animate-spin" /> : icon}
        {children}
      </button>
    );
  },
);

export function IconButton({ label, active, className, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      className={cx(
        'no-drag grid size-10 place-items-center rounded-xl transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-violet-soft/60 disabled:opacity-40',
        active ? 'bg-violet/20 text-violet-soft' : 'text-soft hover:text-white hover:bg-white/[0.07]',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Card({ className, children, ...rest }: { className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx('rounded-2xl glass hairline', className)} {...rest}>
      {children}
    </div>
  );
}

export function PageHeader({ eyebrow, title, subtitle, right }: { eyebrow?: string; title: string; subtitle?: string; right?: ReactNode }) {
  return (
    <div className="mb-8 flex items-end justify-between gap-6">
      <div>
        {eyebrow && <div className="mb-2 text-[11px] font-semibold uppercase tracking-[0.22em] text-violet-soft/80">{eyebrow}</div>}
        <h1 className="font-display text-[30px] font-semibold leading-tight tracking-[-0.01em] text-white">{title}</h1>
        {subtitle && <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-mute">{subtitle}</p>}
      </div>
      {right}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...rest }, ref) {
  return (
    <input
      ref={ref}
      className={cx(
        'no-drag h-11 w-full rounded-xl border border-line bg-black/30 px-3.5 text-[14px] text-white placeholder:text-white/25 outline-none transition focus:border-violet/60 focus:bg-black/40 focus:ring-4 focus:ring-violet/10',
        className,
      )}
      {...rest}
    />
  );
});

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <div className="mb-1.5 text-[13px] font-medium text-soft">{label}</div>
      {children}
      {hint && <div className="mt-1.5 text-[12px] text-mute">{hint}</div>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <div className={cx('flex items-center justify-between gap-6 py-3', disabled && 'opacity-50')}>
      <div>
        <div className="text-[14px] text-white/90">{label}</div>
        {description && <div className="mt-0.5 text-[12.5px] leading-relaxed text-mute">{description}</div>}
      </div>
      <button
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cx('no-drag relative h-6 w-11 shrink-0 rounded-full border transition-colors duration-200', checked ? 'border-violet/50 bg-violet' : 'border-line-strong bg-white/[0.08]')}
      >
        <motion.span layout transition={{ type: 'spring', stiffness: 600, damping: 35 }} className={cx('absolute top-0.5 size-[18px] rounded-full bg-white shadow', checked ? 'right-0.5' : 'left-0.5')} />
      </button>
    </div>
  );
}

export function Select<T extends string>({ value, onChange, options, className }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; className?: string }) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className={cx('no-drag h-10 rounded-xl border border-line bg-[#14141a] px-3 text-[13.5px] text-white outline-none focus:border-violet/60', className)}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function Slider({ value, min, max, step = 1, onChange, className, label }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; className?: string; label: string }) {
  const fill = ((value - min) / (max - min)) * 100;
  return (
    <input
      type="range"
      aria-label={label}
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className={cx('no-drag w-full', className)}
      style={{ ['--fill' as string]: `${fill}%` }}
    />
  );
}

export function Row({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 py-3">
      <div className="min-w-0">
        <div className="text-[14px] text-white/90">{label}</div>
        {description && <div className="mt-0.5 text-[12.5px] leading-relaxed text-mute">{description}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

export function Avatar({ value, size = 36, speaking, muted, className }: { value: string; size?: number; speaking?: boolean; muted?: boolean; className?: string }) {
  const hue = [...value].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  return (
    <div
      className={cx('relative grid shrink-0 place-items-center rounded-full font-semibold text-white', speaking && 'speaking', className)}
      style={{ width: size, height: size, fontSize: size * 0.44, background: `linear-gradient(140deg, hsl(${hue} 55% 42%), hsl(${(hue + 50) % 360} 60% 28%))` }}
    >
      {value}
      {muted && <span className="absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-panel bg-bad" />}
    </div>
  );
}

export function Pill({ tone = 'neutral', children, className }: { tone?: 'neutral' | 'good' | 'warn' | 'bad' | 'violet' | 'cyan'; children: ReactNode; className?: string }) {
  const tones = {
    neutral: 'bg-white/[0.06] text-soft border-line',
    good: 'bg-good/10 text-good border-good/20',
    warn: 'bg-warn/10 text-warn border-warn/20',
    bad: 'bg-bad/10 text-bad border-bad/20',
    violet: 'bg-violet/15 text-violet-soft border-violet/25',
    cyan: 'bg-cyan/10 text-cyan border-cyan/20',
  };
  return <span className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11.5px] font-medium', tones[tone], className)}>{children}</span>;
}

export function ErrorPanel({ title, detail, onRetry, retryLabel = 'Try again', children }: { title: string; detail: string; onRetry?: () => void; retryLabel?: string; children?: ReactNode }) {
  return (
    <div className="rounded-2xl border border-bad/20 bg-bad/[0.06] p-5">
      <div className="flex gap-3">
        <AlertTriangle className="mt-0.5 size-5 shrink-0 text-bad" />
        <div className="min-w-0 flex-1">
          <div className="text-[14.5px] font-semibold text-white">{title}</div>
          <p className="mt-1 text-[13px] leading-relaxed text-soft">{detail}</p>
          {(onRetry || children) && (
            <div className="mt-4 flex flex-wrap gap-2">
              {onRetry && (
                <Button size="sm" variant="subtle" icon={<RotateCw className="size-3.5" />} onClick={onRetry}>
                  {retryLabel}
                </Button>
              )}
              {children}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <defs>
        <linearGradient id="svg-l" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#a78bfa" />
          <stop offset="1" stopColor="#5b2fd6" />
        </linearGradient>
        <linearGradient id="svg-c" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#22d3ee" stopOpacity="0" />
          <stop offset="1" stopColor="#22d3ee" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#svg-l)" />
      <path d="M26 21.5v21l17-10.5z" fill="#fff" />
      <path d="M14 48c6 3 30 3 36 0" stroke="url(#svg-c)" strokeWidth="2.5" fill="none" strokeLinecap="round" />
    </svg>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border border-line-strong bg-white/[0.05] px-1.5 py-0.5 font-mono text-[11px] text-soft">{children}</kbd>;
}

export function Empty({ icon, title, detail, action }: { icon: ReactNode; title: string; detail: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line-strong px-6 py-12 text-center">
      <div className="mb-3 grid size-12 place-items-center rounded-2xl bg-white/[0.05] text-violet-soft">{icon}</div>
      <div className="text-[14.5px] font-medium text-white">{title}</div>
      <div className="mt-1 max-w-sm text-[13px] text-mute">{detail}</div>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
