// mDNS / Bonjour room advertisement and discovery on the local network.
import { Bonjour, type Browser, type Service } from 'bonjour-service';
import { MDNS_SERVICE_TYPE, PROTOCOL_VERSION } from '../../shared/protocol';

export interface DiscoveredRoom {
  key: string;
  code: string;
  name: string;
  hostName: string;
  locked: boolean;
  participants: number;
  max: number;
  addresses: string[];
  port: number;
  v: number;
  lastSeen: number;
}

export class Discovery {
  private bonjour: Bonjour | null = null;
  private published: Service | null = null;
  private browser: Browser | null = null;
  private rooms = new Map<string, DiscoveredRoom>();
  onUpdate?: (rooms: DiscoveredRoom[]) => void;

  private get b(): Bonjour {
    if (!this.bonjour) this.bonjour = new Bonjour({}, () => {});
    return this.bonjour;
  }

  publish(info: { code: string; name: string; hostName: string; locked: boolean; max: number; port: number; participants: number }) {
    this.unpublish();
    this.published = this.b.publish({
      name: `SVW-${info.code}`,
      type: MDNS_SERVICE_TYPE,
      protocol: 'tcp',
      port: info.port,
      txt: { code: info.code, name: info.name.slice(0, 48), host: info.hostName.slice(0, 32), locked: info.locked ? '1' : '0', max: String(info.max), n: String(info.participants), v: String(PROTOCOL_VERSION) },
    });
    this.published.on('error', () => {});
  }

  updateCount(participants: number) {
    const svc = this.published as (Service & { txt?: Record<string, string> }) | null;
    if (!svc?.txt) return;
    // bonjour-service has no in-place TXT update; re-announce only on change
    if (svc.txt.n === String(participants)) return;
    const t = svc.txt;
    this.publish({ code: t.code, name: t.name, hostName: t.host, locked: t.locked === '1', max: Number(t.max), port: svc.port, participants });
  }

  unpublish() {
    if (this.published) {
      try {
        this.published.stop?.();
      } catch {
        /* ignore */
      }
      this.published = null;
    }
  }

  startBrowsing() {
    if (this.browser) {
      this.browser.update();
      return;
    }
    this.browser = this.b.find({ type: MDNS_SERVICE_TYPE, protocol: 'tcp' });
    this.browser.on('up', (s: Service) => this.upsert(s));
    this.browser.on('down', (s: Service) => {
      this.rooms.delete(s.name);
      this.emit();
    });
  }

  refresh() {
    this.rooms.clear();
    this.emit();
    if (this.browser) this.browser.update();
    else this.startBrowsing();
  }

  stopBrowsing() {
    this.browser?.stop();
    this.browser = null;
  }

  list(): DiscoveredRoom[] {
    return [...this.rooms.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  }

  private upsert(s: Service) {
    const txt = (s.txt ?? {}) as Record<string, string>;
    if (!txt.code) return;
    const addresses = (s.addresses ?? []).filter((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
    this.rooms.set(s.name, {
      key: s.name,
      code: String(txt.code),
      name: String(txt.name ?? 'Room'),
      hostName: String(txt.host ?? 'Host'),
      locked: txt.locked === '1',
      participants: Number(txt.n ?? 0),
      max: Number(txt.max ?? 8),
      addresses,
      port: s.port,
      v: Number(txt.v ?? 0),
      lastSeen: Date.now(),
    });
    this.emit();
  }

  private emit() {
    this.onUpdate?.(this.list());
  }

  destroy() {
    this.unpublish();
    this.stopBrowsing();
    this.bonjour?.unpublishAll();
    this.bonjour?.destroy();
    this.bonjour = null;
  }
}
