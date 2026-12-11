import { useEffect, useState } from 'react';
import { Users } from 'lucide-react';
import { Page } from '../components/Shell';
import { Avatar, Card, Empty, PageHeader, Pill } from '../components/ui';
import { api } from '../lib/api';
import { useSession } from '../stores/session';

export function FriendsPage() {
  const [people, setPeople] = useState<Awaited<ReturnType<typeof api.db.people>>>([]);
  const live = useSession((s) => s.participants);
  const you = useSession((s) => s.you);
  useEffect(() => void api.db.people().then(setPeople), [live.length]);
  const now = live.filter((p) => p.connected && p.id !== you);

  return (
    <Page>
      <PageHeader eyebrow="People" title="Friends & recent participants" subtitle="People you have watched with recently. This list is stored only on your laptop." />
      {now.length > 0 && (
        <section className="mb-8">
          <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.14em] text-mute">In your room now</h2>
          <div className="grid grid-cols-4 gap-3">
            {now.map((p) => (
              <Card key={p.id} className="flex items-center gap-3 p-4">
                <Avatar value={p.avatar} size={38} />
                <div className="min-w-0">
                  <div className="truncate text-[14px] text-white">{p.name}</div>
                  <Pill tone="good" className="mt-1">
                    Watching
                  </Pill>
                </div>
              </Card>
            ))}
          </div>
        </section>
      )}
      <h2 className="mb-3 text-[13px] font-semibold uppercase tracking-[0.14em] text-mute">Recently watched with</h2>
      {people.length === 0 ? (
        <Empty icon={<Users className="size-6" />} title="No one yet" detail="When friends join your rooms (or you join theirs) they show up here." />
      ) : (
        <Card className="divide-y divide-line">
          {people.map((p) => (
            <div key={p.name} className="flex items-center gap-3 px-5 py-3">
              <Avatar value={p.avatar} size={34} />
              <div className="flex-1 text-[14px] text-white">{p.name}</div>
              <div className="text-[12px] text-mute">
                {p.times} session{p.times > 1 ? 's' : ''} · last {new Date(p.last_seen).toLocaleDateString()}
              </div>
            </div>
          ))}
        </Card>
      )}
    </Page>
  );
}
