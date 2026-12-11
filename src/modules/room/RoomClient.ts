// WebSocket client for a LAN room: join handshake, clock sync, automatic reconnection with resume token.
import { PROTOCOL_VERSION, parseServerMsg, type ClientMsg, type ServerMsg, type ErrorCode } from '../../../shared/protocol';
import { ClockEstimator } from '../../../shared/sync';

export type Welcome = Extract<ServerMsg, { t: 'welcome' }>;
export type ConnStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

export class JoinError extends Error {
  constructor(public code: ErrorCode | 'TIMEOUT' | 'UNREACHABLE' | 'CLOSED', message: string) {
    super(message);
  }
}

export const localNow = () => performance.timeOrigin + performance.now();

export interface JoinParams {
  url: string; // ws://ip:port
  name: string;
  avatar: string;
  password?: string;
  hostKey?: string;
}

export class RoomClient {
  readonly clock = new ClockEstimator();
  private ws: WebSocket | null = null;
  private resumeToken: string | null = null;
  private pingId = 0;
  private pingTimer: number | null = null;
  private reconnectTimer: number | null = null;
  private attempts = 0;
  private closedByUser = false;
  status: ConnStatus = 'connecting';
  onMessage?: (m: ServerMsg) => void;
  onStatus?: (s: ConnStatus, info?: { attempt: number; reason?: string }) => void;

  constructor(private params: JoinParams) {}

  /** Connects and resolves with the welcome, or rejects with a clear JoinError. Never fakes success. */
  join(timeoutMs = 8_000): Promise<Welcome> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.params.url);
      } catch {
        reject(new JoinError('UNREACHABLE', 'That address is not valid.'));
        return;
      }
      this.ws = ws;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        ws.close();
        reject(new JoinError('TIMEOUT', 'The host did not answer in time.'));
      }, timeoutMs);

      ws.onopen = () => this.sendRaw(ws, { t: 'hello', v: PROTOCOL_VERSION, name: this.params.name, avatar: this.params.avatar, password: this.params.password, hostKey: this.params.hostKey, resumeToken: this.resumeToken ?? undefined });
      ws.onmessage = (ev) => {
        const m = parseServerMsg(String(ev.data));
        if (!m) return;
        if (!settled) {
          if (m.t === 'welcome') {
            settled = true;
            clearTimeout(timer);
            this.resumeToken = m.resumeToken;
            this.attempts = 0;
            this.setStatus('connected');
            this.startPings();
            resolve(m);
            this.onMessage?.(m);
            return;
          }
          if (m.t === 'error' && m.fatal) {
            settled = true;
            clearTimeout(timer);
            reject(new JoinError(m.code, m.message));
            return;
          }
          if (m.t === 'pong') return this.onPong(m);
          return;
        }
        if (m.t === 'pong') return this.onPong(m);
        this.onMessage?.(m);
      };
      ws.onerror = () => {};
      ws.onclose = (ev) => {
        this.stopPings();
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new JoinError('UNREACHABLE', 'Could not reach the host.'));
          return;
        }
        if (this.ws !== ws) return;
        if (this.closedByUser || ev.code === 4002 || ev.code === 4003 || ev.code === 1000) {
          this.setStatus('closed', ev.reason);
          return;
        }
        this.scheduleReconnect();
      };
    });
  }

  private scheduleReconnect() {
    this.attempts++;
    if (this.attempts > 40) {
      this.setStatus('closed', 'Gave up reconnecting');
      return;
    }
    this.setStatus('reconnecting');
    const delay = Math.min(5_000, 400 * 2 ** Math.min(this.attempts - 1, 4));
    this.reconnectTimer = window.setTimeout(() => {
      this.join(6_000).catch((e: JoinError) => {
        if (['WRONG_PASSWORD', 'ROOM_FULL', 'VERSION_MISMATCH'].includes(e.code)) this.setStatus('closed', e.message);
        else if (!this.closedByUser) this.scheduleReconnect();
      });
    }, delay);
  }

  private setStatus(s: ConnStatus, reason?: string) {
    this.status = s;
    this.onStatus?.(s, { attempt: this.attempts, reason });
  }

  private startPings() {
    this.stopPings();
    // burst for a fast initial estimate, then steady sampling
    let burst = 10;
    const tick = () => {
      this.send({ t: 'ping', id: ++this.pingId, c0: localNow() });
      this.pingTimer = window.setTimeout(tick, burst-- > 0 ? 120 : 2_000);
    };
    tick();
  }
  private stopPings() {
    if (this.pingTimer) clearTimeout(this.pingTimer);
    this.pingTimer = null;
  }
  private onPong(m: Extract<ServerMsg, { t: 'pong' }>) {
    this.clock.addSample(m.c0, m.s1, m.s2, localNow());
  }

  serverNow(): number {
    return this.clock.toServer(localNow());
  }

  send(m: ClientMsg) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.sendRaw(this.ws, m);
  }
  private sendRaw(ws: WebSocket, m: ClientMsg) {
    ws.send(JSON.stringify(m));
  }

  close() {
    this.closedByUser = true;
    this.stopPings();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close(1000, 'leave');
    this.ws = null;
    this.setStatus('closed');
  }
}
