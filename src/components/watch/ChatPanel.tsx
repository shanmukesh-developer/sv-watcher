import { Fragment, useEffect, useRef, useState } from 'react';
import { Send, Smile } from 'lucide-react';
import { useSession } from '../../stores/session';
import { Avatar, cx } from '../ui';
import { findTimestamps, formatTime } from '../../../shared/sync';
import { ALLOWED_REACTIONS, type ChatMessage } from '../../../shared/protocol';

const EMOJIS = ['😂', '😭', '😍', '🔥', '👏', '😮', '😱', '💀', '❤️', '👀', '🍿', '🎬', '🙌', '😴', '🤯', '👍'];

function MessageText({ text, onTimestamp }: { text: string; onTimestamp: (ms: number) => void }) {
  const stamps = findTimestamps(text);
  if (!stamps.length) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let last = 0;
  stamps.forEach((s, i) => {
    parts.push(<Fragment key={`t${i}`}>{text.slice(last, s.index)}</Fragment>);
    parts.push(
      <button key={`s${i}`} onClick={() => onTimestamp(s.ms)} title={`Jump everyone to ${formatTime(s.ms)}`} className="rounded-md bg-cyan/10 px-1 font-mono text-cyan hover:bg-cyan/20">
        {s.text}
      </button>,
    );
    last = s.index + s.text.length;
  });
  parts.push(<Fragment key="end">{text.slice(last)}</Fragment>);
  return <>{parts}</>;
}

export function ChatPanel({ onTimestamp, positionMs }: { onTimestamp: (ms: number) => void; positionMs: () => number }) {
  const chat = useSession((s) => s.chat);
  const you = useSession((s) => s.you);
  const send = useSession((s) => s.sendChat);
  const react = useSession((s) => s.react);
  const markRead = useSession((s) => s.markRead);
  const [text, setText] = useState('');
  const [emoji, setEmoji] = useState(false);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
    markRead();
  }, [chat.length, markRead]);

  const submit = () => {
    if (!text.trim()) return;
    send(text);
    setText('');
    setEmoji(false);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div ref={list} className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {chat.length === 0 && <div className="pt-6 text-center text-[12.5px] text-mute">Say hi! Tip: type a time like 1:25:30 and others can click it to jump there.</div>}
        {chat.map((m: ChatMessage) =>
          m.kind === 'system' ? (
            <div key={m.id} className="text-center text-[11.5px] text-mute">
              {m.text} · {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </div>
          ) : (
            <div key={m.id} className={cx('flex gap-2.5', m.from === you && 'flex-row-reverse')}>
              <Avatar value={m.avatar} size={28} />
              <div className={cx('max-w-[80%]', m.from === you && 'text-right')}>
                <div className="mb-0.5 text-[11px] text-mute">
                  {m.from === you ? 'You' : m.fromName} · {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </div>
                <div className={cx('inline-block rounded-2xl px-3 py-2 text-left text-[13.5px] leading-snug break-words selectable', m.from === you ? 'rounded-tr-md bg-violet/25 text-white' : 'rounded-tl-md bg-white/[0.06] text-white/90')}>
                  <MessageText text={m.text} onTimestamp={onTimestamp} />
                </div>
              </div>
            </div>
          ),
        )}
      </div>
      <div className="flex items-center justify-between gap-1 border-t border-line px-3 py-2">
        {ALLOWED_REACTIONS.slice(0, 7).map((e) => (
          <button key={e} onClick={() => react(e)} className="grid size-8 place-items-center rounded-lg text-[17px] transition hover:scale-110 hover:bg-white/[0.06]" title="Send reaction">
            {e}
          </button>
        ))}
      </div>
      <div className="relative border-t border-line p-3">
        {emoji && (
          <div className="absolute right-3 bottom-[60px] left-3 grid grid-cols-8 gap-1 rounded-2xl border border-line-strong bg-[#15151c] p-2 shadow-2xl">
            {EMOJIS.map((e) => (
              <button key={e} onClick={() => setText((t) => t + e)} className="grid h-9 place-items-center rounded-lg text-[18px] hover:bg-white/[0.07]">
                {e}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5 rounded-xl border border-line bg-black/30 pr-1.5 pl-3 focus-within:border-violet/50">
          <input
            value={text}
            maxLength={500}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') submit();
            }}
            placeholder="Message the room…"
            className="h-10 min-w-0 flex-1 bg-transparent text-[13.5px] text-white outline-none placeholder:text-white/25"
          />
          <button onClick={() => setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}${formatTime(positionMs())} `)} className="rounded-md px-1.5 py-1 font-mono text-[11px] text-cyan hover:bg-cyan/10" title="Insert current time">
            ⏱
          </button>
          <button onClick={() => setEmoji(!emoji)} className={cx('grid size-8 place-items-center rounded-lg hover:bg-white/[0.06]', emoji ? 'text-violet-soft' : 'text-mute')} aria-label="Emoji">
            <Smile className="size-[18px]" />
          </button>
          <button onClick={submit} disabled={!text.trim()} className="grid size-8 place-items-center rounded-lg bg-violet text-white disabled:opacity-30" aria-label="Send">
            <Send className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
