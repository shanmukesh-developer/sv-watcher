// Network diagnostics: interfaces, port availability and host reachability classification.
import { networkInterfaces } from 'node:os';
import { request } from 'node:http';
import { createServer } from 'node:net';

export interface LanAddress {
  name: string;
  address: string;
  netmask: string;
  cidr: string | null;
}

export function lanAddresses(): LanAddress[] {
  const out: LanAddress[] = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue;
      if (i.address.startsWith('169.254.')) continue; // link-local (no DHCP)
      out.push({ name, address: i.address, netmask: i.netmask, cidr: i.cidr });
    }
  }
  // prefer Wi-Fi / Ethernet over virtual adapters (Hyper-V, VirtualBox, VPN)
  const score = (n: string) => (/wi-?fi|wlan|wireless/i.test(n) ? 0 : /ethernet|eth/i.test(n) ? 1 : /vethernet|virtual|vmware|vbox|hyper|wsl|tailscale|zerotier|vpn/i.test(n) ? 3 : 2);
  return out.sort((a, b) => score(a.name) - score(b.name));
}

export function sameSubnet(a: string, b: string, mask: string): boolean {
  const n = (ip: string) => ip.split('.').reduce((acc, x) => (acc << 8) + Number(x), 0) >>> 0;
  return ((n(a) & n(mask)) >>> 0) === ((n(b) & n(mask)) >>> 0);
}

export type ProbeResult =
  | { ok: true; ms: number; code: string; name: string }
  | { ok: false; kind: 'refused' | 'timeout' | 'unreachable' | 'not_svw' | 'error'; message: string; ms: number };

export function probeHost(host: string, port: number, timeoutMs = 3_000): Promise<ProbeResult> {
  const t0 = Date.now();
  return new Promise((resolve) => {
    const req = request({ host, port, path: '/svw-probe', method: 'GET', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (body += d.slice(0, 2000)));
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          if (j.app === 'sv-watcher') return resolve({ ok: true, ms: Date.now() - t0, code: String(j.code), name: String(j.name) });
        } catch {
          /* fallthrough */
        }
        resolve({ ok: false, kind: 'not_svw', message: 'Something answered on that port, but it is not an SV Watcher room.', ms: Date.now() - t0 });
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, kind: 'timeout', message: 'No answer from that address.', ms: Date.now() - t0 });
    });
    req.on('error', (e: NodeJS.ErrnoException) => {
      const ms = Date.now() - t0;
      if (e.code === 'ECONNREFUSED') return resolve({ ok: false, kind: 'refused', message: 'The laptop answered but no room is open on that port.', ms });
      if (e.code === 'EHOSTUNREACH' || e.code === 'ENETUNREACH') return resolve({ ok: false, kind: 'unreachable', message: 'That address cannot be reached from this network.', ms });
      resolve({ ok: false, kind: 'error', message: e.message, ms });
    });
    req.end();
  });
}

export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
  });
}

/** Explain a failed join in student-friendly words, including the client-isolation case. */
export function explainProbeFailure(r: Extract<ProbeResult, { ok: false }>, ctx: { discoveredViaMdns: boolean; sameSubnet: boolean }): { title: string; detail: string; isolation: boolean } {
  if (r.kind === 'timeout' && (ctx.discoveredViaMdns || ctx.sameSubnet)) {
    return {
      title: 'Your Wi-Fi may be blocking devices from talking to each other',
      detail:
        'Your Wi-Fi network may block communication between connected devices. Please try another permitted local network or contact the network administrator. Also check that the host allowed SV Watcher through Windows Firewall (Private and Public networks).',
      isolation: true,
    };
  }
  if (r.kind === 'timeout') return { title: 'Host did not answer', detail: 'Check the IP address, make sure both laptops are on the same Wi-Fi, and that the host allowed SV Watcher in Windows Firewall.', isolation: false };
  if (r.kind === 'refused') return { title: 'No room on that port', detail: 'The laptop is reachable, but the room is closed or uses another port. Ask the host for the current invite.', isolation: false };
  if (r.kind === 'unreachable') return { title: 'Network unreachable', detail: 'You are not on the same network as the host. Connect to the same Wi-Fi and try again.', isolation: false };
  if (r.kind === 'not_svw') return { title: 'Not an SV Watcher room', detail: r.message, isolation: false };
  return { title: 'Could not connect', detail: r.message, isolation: false };
}
