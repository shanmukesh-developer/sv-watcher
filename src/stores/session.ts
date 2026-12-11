// Watch-party session: room connection, playback sync, media, voice and chat state.
import { create } from 'zustand';
import { api, errMsg, type OpenedMedia } from '../lib/api';
import { RoomClient, JoinError, type ConnStatus } from '../modules/room/RoomClient';
import { SyncController, type SyncSnapshot } from '../modules/sync/SyncController';
import { VoiceMesh, type PeerState } from '../modules/voice/VoiceMesh';
import type { PlayerEngine } from '../modules/player/engine';
import { useApp } from './app';
import { DEFAULT_DRIFT_POLICY, type DriftPolicy } from '../../shared/sync';
import type { ChatMessage, MediaInfo, Participant, PlaybackState, RoomInfo, ServerMsg } from '../../shared/protocol';

export interface Reaction {
  id: number;
  emoji: string;
  name: string;
  x: number;
}
export interface SeekRequest {
  id: number;
  fromName: string;
  positionMs: number;
}
export interface JoinFailure {
  title: string;
  detail: string;
  code: string;
  isolation?: boolean;
}

interface SessionState {
  status: ConnStatus | 'idle';
  closeReason: string | null;
  room: RoomInfo | null;
  you: string | null;
  isHost: boolean;
  hostInfo: { addresses: string[]; port: number } | null;
  /** set when the room lives on the online relay instead of a laptop */
  online: boolean;
  joinedAddress: string | null;
  participants: Participant[];
  reference: MediaInfo | null;
  chat: ChatMessage[];
  unread: number;
  reactions: Reaction[];
  seekRequests: SeekRequest[];
  playback: PlaybackState | null;
  sync: SyncSnapshot | null;
  media: OpenedMedia | null;
  mediaInfo: MediaInfo | null;
  voice: { enabled: boolean; muted: boolean; levels: Record<string, number>; peers: Record<string, PeerState>; error: string | null };
  host(opts: { name: string; password?: string; maxParticipants: number; voiceAllowed: boolean; guestControl: boolean; visible: boolean }): Promise<void>;
  join(url: string, password?: string, label?: { address: string }): Promise<void>;
  hostOnline(opts: { name: string; password?: string; maxParticipants: number; voiceAllowed: boolean; guestControl: boolean }): Promise<void>;
  joinOnline(wsUrl: string, code: string, password?: string): Promise<void>;
  leave(): Promise<void>;
  setMedia(m: OpenedMedia | null): void;
  publishMediaInfo(info: MediaInfo | null): void;
  attachEngine(engine: PlayerEngine | null): void;
  control(cmd: 'PLAY' | 'PAUSE' | 'SEEK' | 'SPEED_CHANGE', positionMs: number, rate?: number): void;
  requestSeek(positionMs: number): void;
  resolveSeekRequest(id: number, accept: boolean): void;
  sendChat(text: string): void;
  react(emoji: string): void;
  toggleVoice(): Promise<void>;
  setMuted(m: boolean): void;
  setPtt(held: boolean): void;
  setPeerVolume(id: string, v: number): void;
  kick(id: string): void;
  setGuestControl(v: boolean): void;
  markRead(): void;
  driftPolicy(): DriftPolicy;
}

let client: RoomClient | null = null;
let sync: SyncController | null = null;
let voice: VoiceMesh | null = null;
let engine: PlayerEngine | null = null;
let reactionId = 0;
let seekReqId = 0;
export const sessionRefs = {
  get client() {
    return client;
  },
  get sync() {
    return sync;
  },
  get voice() {
    return voice;
  },
};

const chime = () => {
  if (!useApp.getState().settings.messageSounds) return;
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.25);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.3);
    setTimeout(() => void ctx.close(), 500);
  } catch {
    /* ignore */
  }
};

export function joinErrorText(e: unknown): JoinFailure {
  if (e instanceof JoinError) {
    switch (e.code) {
      case 'WRONG_PASSWORD':
        return { code: e.code, title: 'Incorrect password', detail: 'Ask the host for the room password and try again.' };
      case 'ROOM_FULL':
        return { code: e.code, title: 'Room is full', detail: e.message };
      case 'VERSION_MISMATCH':
        return { code: e.code, title: 'Different app versions', detail: e.message };
      case 'TIMEOUT':
        return { code: e.code, title: 'Connection timed out', detail: 'The host did not answer. Check that you are on the same Wi-Fi and the host allowed SV Watcher in Windows Firewall.' };
      case 'UNREACHABLE':
        return { code: e.code, title: 'Host unavailable', detail: 'Could not reach the host. The room may have closed, or your network blocks the connection.' };
      default:
        return { code: e.code, title: 'Could not join', detail: e.message };
    }
  }
  return { code: 'ERROR', title: 'Could not join', detail: errMsg(e) };
}

/** Public STUN lets most home and mobile networks connect voice directly; a TURN server (Settings → Network) covers strict networks. */
function onlineIceServers(): RTCIceServer[] {
  const s = useApp.getState().settings;
  const list: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  if (s.turnUrl.trim()) list.push({ urls: s.turnUrl.trim(), username: s.turnUser || undefined, credential: s.turnPass || undefined });
  return list;
}

export const useSession = create<SessionState>((set, get) => {
  const toast = useApp.getState().toast;

  function voiceSettings() {
    const s = useApp.getState().settings;
    return { micId: s.micId || undefined, speakerId: s.speakerId || undefined, echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl, sensitivity: s.sensitivity };
  }

  function onMessage(m: ServerMsg) {
    switch (m.t) {
      case 'welcome': {
        const me = m.participants.find((p) => p.id === m.you);
        set({ room: m.room, you: m.you, isHost: !!me?.isHost, participants: m.participants, reference: m.reference, chat: m.chat, playback: m.state, closeReason: null });
        sync?.setState(m.state);
        // re-announce local state after a reconnect
        const info = get().mediaInfo;
        if (info) client?.send({ t: 'media', media: info });
        if (voice?.enabled) client?.send({ t: 'voice', enabled: true, muted: voice.isMuted });
        voice?.sync(m.participants);
        for (const p of m.participants) if (p.id !== m.you) void api.db.touchPerson(p.name, p.avatar);
        break;
      }
      case 'state':
        set({ playback: m.state });
        sync?.setState(m.state);
        break;
      case 'participants': {
        const me = m.participants.find((p) => p.id === get().you);
        set({ participants: m.participants, reference: m.reference, isHost: !!me?.isHost });
        voice?.sync(m.participants);
        break;
      }
      case 'chat': {
        set({ chat: [...get().chat, m.message].slice(-300), unread: get().unread + (m.message.from !== get().you ? 1 : 0) });
        if (m.message.kind === 'user' && m.message.from !== get().you) chime();
        if (m.message.kind === 'system' && /joined/.test(m.message.text)) {
          const p = get().participants.find((x) => m.message.text.startsWith(x.name));
          if (p && p.id !== get().you) void api.db.touchPerson(p.name, p.avatar);
        }
        break;
      }
      case 'reaction': {
        if (!useApp.getState().settings.reactions) break;
        const name = get().participants.find((p) => p.id === m.from)?.name ?? '';
        const r: Reaction = { id: ++reactionId, emoji: m.emoji, name, x: 10 + Math.random() * 80 };
        set({ reactions: [...get().reactions, r].slice(-30) });
        setTimeout(() => set({ reactions: get().reactions.filter((x) => x.id !== r.id) }), 3200);
        break;
      }
      case 'seek_request':
        set({ seekRequests: [...get().seekRequests, { id: ++seekReqId, fromName: m.fromName, positionMs: m.positionMs }].slice(-3) });
        break;
      case 'signal':
        void voice?.handleSignal(m.from, m.data);
        break;
      case 'room':
        set({ room: m.room });
        break;
      case 'kicked':
        teardown('The host removed you from the room.');
        break;
      case 'ended':
        teardown(m.reason);
        break;
      case 'error':
        if (!m.fatal) toast({ kind: 'error', title: m.message });
        break;
      case 'pong':
        break;
    }
  }

  function teardown(reason: string | null) {
    voice?.destroy();
    voice = null;
    sync?.destroy();
    sync = null;
    const c = client;
    client = null;
    if (c) {
      c.onStatus = undefined; // closing must not re-enter teardown
      c.onMessage = undefined;
      c.close();
    }
    set({ status: reason ? 'closed' : 'idle', closeReason: reason, voice: { enabled: false, muted: true, levels: {}, peers: {}, error: null }, sync: null });
  }

  async function connect(url: string, extra: { password?: string; hostKey?: string }) {
    const profile = useApp.getState().profile!;
    const c = new RoomClient({ url, name: profile.username, avatar: profile.avatar, ...extra });
    c.onMessage = onMessage;
    c.onStatus = (s, info) => {
      set({ status: s });
      if (s === 'closed' && client === c && info?.reason) teardown(info.reason === 'leave' ? null : info.reason);
      if (s === 'closed' && client === c && !info?.reason) teardown('Lost connection to the host.');
    };
    set({ status: 'connecting', closeReason: null, chat: [], participants: [], reactions: [], seekRequests: [], unread: 0 });
    await c.join();
    client = c;
    set({ status: 'connected' });
    if (engine) startSync();
  }

  function startSync() {
    if (!client || !engine) return;
    sync?.destroy();
    sync = new SyncController(client, engine, () => get().mediaInfo?.durationMs ?? 0, get().driftPolicy());
    sync.onSnapshot = (s) => set({ sync: s });
    const st = get().playback;
    if (st) sync.setState(st);
  }

  return {
    status: 'idle',
    closeReason: null,
    room: null,
    you: null,
    isHost: false,
    hostInfo: null,
    online: false,
    joinedAddress: null,
    participants: [],
    reference: null,
    chat: [],
    unread: 0,
    reactions: [],
    seekRequests: [],
    playback: null,
    sync: null,
    media: null,
    mediaInfo: null,
    voice: { enabled: false, muted: true, levels: {}, peers: {}, error: null },

    async host(opts) {
      const profile = useApp.getState().profile!;
      const res = await api.room.create({ ...opts, hostName: profile.username });
      set({ hostInfo: { addresses: res.addresses, port: res.port }, online: false, joinedAddress: `127.0.0.1:${res.port}` });
      try {
        await connect(`ws://127.0.0.1:${res.port}`, { hostKey: res.hostKey });
      } catch (e) {
        await api.room.stop();
        set({ hostInfo: null });
        throw e;
      }
    },

    async hostOnline(opts) {
      const profile = useApp.getState().profile!;
      const res = await api.online.create(useApp.getState().settings.onlineServer, { ...opts, hostName: profile.username });
      set({ hostInfo: null, online: true, joinedAddress: 'Online room' });
      try {
        await connect(res.wsUrl, { hostKey: res.hostKey });
      } catch (e) {
        set({ online: false });
        throw e;
      }
    },

    async joinOnline(wsUrl, code, password) {
      await connect(wsUrl, { password });
      set({ hostInfo: null, online: true, joinedAddress: 'Online room' });
      const r = get().room;
      if (r) void api.db.addRecentRoom({ id: r.id, room_name: r.name, host_name: r.hostName, address: 'online', code });
    },

    async join(url, password, label) {
      await connect(url, { password });
      set({ hostInfo: null, online: false, joinedAddress: label?.address ?? url.replace('ws://', '') });
      const r = get().room;
      if (r) void api.db.addRecentRoom({ id: r.id, room_name: r.name, host_name: r.hostName, address: label?.address ?? url.replace('ws://', ''), code: r.code });
    },

    async leave() {
      const wasHost = get().isHost;
      const wasOnline = get().online;
      if (wasHost) client?.send({ t: 'end' });
      // give the end message a moment to leave before the socket closes
      if (wasHost && wasOnline) await new Promise((r) => setTimeout(r, 150));
      teardown(null);
      if (wasHost && !wasOnline) await api.room.stop();
      set({ room: null, you: null, isHost: false, hostInfo: null, online: false, participants: [], chat: [], playback: null, reference: null, status: 'idle', closeReason: null });
    },

    setMedia(m) {
      set({ media: m, mediaInfo: null });
      if (!m) client?.send({ t: 'media', media: null });
    },

    publishMediaInfo(info) {
      set({ mediaInfo: info });
      client?.send({ t: 'media', media: info });
      sync?.resync();
    },

    attachEngine(e) {
      engine = e;
      if (!e) {
        sync?.destroy();
        sync = null;
        set({ sync: null });
        return;
      }
      if (client) startSync();
    },

    control(cmd, positionMs, rate) {
      const { isHost, room } = get();
      if (!isHost && !room?.guestControl) {
        toast({ kind: 'info', title: 'Only the host controls playback', detail: 'Click a timestamp in chat to ask the host to jump there.' });
        return;
      }
      // instant local feedback for pause; play/seek are scheduled by the host timeline
      if (cmd === 'PAUSE') engine?.pause();
      client?.send({ t: 'control', cmd, positionMs: Math.max(0, Math.round(positionMs)), rate });
    },

    requestSeek(positionMs) {
      const { isHost, room } = get();
      if (isHost || room?.guestControl) get().control('SEEK', positionMs);
      else {
        client?.send({ t: 'seek_request', positionMs });
        toast({ kind: 'info', title: 'Asked the host to jump', detail: 'The host will see your request.' });
      }
    },

    resolveSeekRequest(id, accept) {
      const r = get().seekRequests.find((x) => x.id === id);
      set({ seekRequests: get().seekRequests.filter((x) => x.id !== id) });
      if (r && accept) get().control('SEEK', r.positionMs);
    },

    sendChat(text) {
      const t = text.trim();
      if (t) client?.send({ t: 'chat', text: t.slice(0, 500) });
    },
    react(emoji) {
      client?.send({ t: 'reaction', emoji });
    },

    async toggleVoice() {
      if (!client || !get().you) return;
      if (voice?.enabled) {
        voice.destroy();
        voice = null;
        set({ voice: { enabled: false, muted: true, levels: {}, peers: {}, error: null } });
        return;
      }
      if (!get().room?.voiceAllowed) {
        toast({ kind: 'info', title: 'Voice chat is off in this room' });
        return;
      }
      const v = new VoiceMesh(client, get().you!, voiceSettings(), get().online ? onlineIceServers() : []);
      v.setPushToTalk(useApp.getState().settings.pushToTalk);
      v.onLevels = (levels) => set({ voice: { ...get().voice, levels } });
      v.onPeerState = (peers) => set({ voice: { ...get().voice, peers } });
      v.onError = (code, message) => {
        set({ voice: { ...get().voice, error: message } });
        toast({ kind: 'error', title: code === 'MIC_DENIED' ? 'Microphone permission denied' : code === 'MIC_UNAVAILABLE' ? 'Microphone unavailable' : 'Voice connection problem', detail: message });
      };
      const ok = await v.enable();
      if (!ok) return;
      voice = v;
      v.setAllVolume(useApp.getState().settings.voiceVolume);
      v.sync(get().participants);
      set({ voice: { ...get().voice, enabled: true, muted: false, error: null } });
    },
    setMuted(m) {
      voice?.setMuted(m);
      set({ voice: { ...get().voice, muted: m } });
    },
    setPtt(held) {
      voice?.setPttHeld(held);
    },
    setPeerVolume(id, v) {
      voice?.setPeerVolume(id, v);
    },
    kick(id) {
      client?.send({ t: 'kick', id });
    },
    setGuestControl(v) {
      client?.send({ t: 'room_settings', guestControl: v });
    },
    markRead() {
      if (get().unread) set({ unread: 0 });
    },
    driftPolicy() {
      const s = useApp.getState().settings;
      return { ...DEFAULT_DRIFT_POLICY, deadbandMs: s.driftDeadband, subtleMs: s.driftSubtle, strongMs: s.driftStrong };
    },
  };
});

/** Apply audio-setting changes to a live voice mesh. */
export function applyVoiceSettings() {
  const s = useApp.getState().settings;
  void voice?.updateSettings({ micId: s.micId || undefined, speakerId: s.speakerId || undefined, echoCancellation: s.echoCancellation, noiseSuppression: s.noiseSuppression, autoGainControl: s.autoGainControl, sensitivity: s.sensitivity });
  voice?.setPushToTalk(s.pushToTalk);
  voice?.setAllVolume(s.voiceVolume);
  sync?.setPolicy(useSession.getState().driftPolicy());
}
