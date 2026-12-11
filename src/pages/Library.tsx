import { useEffect, useState } from 'react';
import { Film, FolderOpen, Trash2, Play, Clock } from 'lucide-react';
import { Page } from '../components/Shell';
import { Button, Card, Empty, PageHeader, IconButton } from '../components/ui';
import { api, errMsg } from '../lib/api';
import { useApp } from '../stores/app';
import { useSession } from '../stores/session';
import { formatTime } from '../../shared/sync';

export function LibraryPage() {
  const go = useApp((s) => s.go);
  const toast = useApp((s) => s.toast);
  const inRoom = useSession((s) => !!s.room);
  const setMedia = useSession((s) => s.setMedia);
  const [items, setItems] = useState<Awaited<ReturnType<typeof api.db.recentMedia>>>([]);
  const load = () => void api.db.recentMedia().then(setItems);
  useEffect(load, []);

  const open = async (id?: number) => {
    if (!inRoom) {
      toast({ kind: 'info', title: 'Join or create a room first', detail: 'Movies play inside a watch room so everyone stays in sync.' });
      go('join');
      return;
    }
    try {
      const m = id === undefined ? await api.media.open() : await api.media.openRecent(id);
      if (m) {
        setMedia(m);
        go('watch');
      }
    } catch (e) {
      const msg = errMsg(e);
      toast({ kind: 'error', title: msg === 'MEDIA_UNAVAILABLE' ? 'Movie file unavailable' : 'Could not open the file', detail: msg === 'MEDIA_UNAVAILABLE' ? 'It was moved, renamed or is on a disconnected drive.' : msg });
    }
  };

  return (
    <Page>
      <PageHeader
        eyebrow="Local media"
        title="Your library"
        subtitle="Movies you have opened on this laptop. Paths stay private on this device and are never sent to other participants."
        right={
          <Button variant="primary" icon={<FolderOpen className="size-4" />} onClick={() => void open()}>
            Open a movie
          </Button>
        }
      />
      {items.length === 0 ? (
        <Empty icon={<Film className="size-6" />} title="No movies yet" detail="Open a movie in a watch room and it will appear here for quick access." />
      ) : (
        <div className="grid grid-cols-3 gap-4">
          {items.map((m) => {
            const pct = m.duration ? Math.min(100, (m.position / m.duration) * 100) : 0;
            return (
              <Card key={m.id} className="group overflow-hidden">
                <button onClick={() => void open(m.id)} className="relative block aspect-video w-full overflow-hidden bg-gradient-to-br from-[#1c1533] via-[#100f18] to-[#0a0a0d] text-left">
                  <div className="absolute inset-0 grid place-items-center">
                    <Film className="size-10 text-violet-soft/40 transition group-hover:scale-110 group-hover:text-violet-soft/70" />
                  </div>
                  <div className="absolute inset-0 grid place-items-center opacity-0 transition group-hover:opacity-100">
                    <div className="grid size-12 place-items-center rounded-full bg-white/90 text-black">
                      <Play className="size-5 translate-x-px" fill="currentColor" />
                    </div>
                  </div>
                  {pct > 0 && <div className="absolute inset-x-0 bottom-0 h-1 bg-white/10"><div className="h-full bg-violet-soft" style={{ width: `${pct}%` }} /></div>}
                </button>
                <div className="flex items-center gap-2 p-3.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium text-white" title={m.file_name}>
                      {m.file_name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1 text-[12px] text-mute">
                      <Clock className="size-3" /> {m.duration ? formatTime(m.duration) : 'Unknown length'}
                      {pct > 1 && pct < 98 && <span>· {Math.round(pct)}% watched</span>}
                    </div>
                  </div>
                  <IconButton label="Remove from library" onClick={() => void api.db.removeMedia(m.id).then(load)}>
                    <Trash2 className="size-4" />
                  </IconButton>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </Page>
  );
}
