// Typed access to the preload bridge.
import type { MediaInfo, RoomInfo } from '../../shared/protocol';

export interface OpenedMedia {
  token: string;
  url: string;
  fileName: string;
  fileSize: number;
  fingerprint: string;
  mediaId: number;
  isAudio: boolean;
  ext: string;
}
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
export interface LanAddress {
  name: string;
  address: string;
  netmask: string;
}
export interface Explain {
  title: string;
  detail: string;
  isolation: boolean;
}
export type ProbeResult = ({ ok: true; ms: number; code: string; name: string }) | ({ ok: false; kind: string; message: string; ms: number; explain?: Explain });

export interface MpvSnap {
  timePos: number | null;
  duration: number | null;
  paused: boolean;
  speed: number;
  eof: boolean;
  tracks: { id: number; type: 'video' | 'audio' | 'sub'; title?: string; lang?: string; codec?: string; selected: boolean; 'demux-w'?: number; 'demux-h'?: number; 'demux-fps'?: number }[];
  hwdec: string | null;
  volume: number;
  mute: boolean;
}

interface Api {
  app: { info(): Promise<{ version: string; platform: string; electron: string; chrome: string; lan: LanAddress[]; userData: string }> };
  db: {
    getProfile(): Promise<{ id: string; username: string; avatar: string } | null>;
    setProfile(name: string, avatar: string): Promise<{ id: string; username: string; avatar: string }>;
    getSettings(): Promise<Record<string, unknown>>;
    setSetting(key: string, value: unknown): Promise<boolean>;
    recentRooms(): Promise<{ id: string; room_name: string; host_name: string; address: string; code: string; last_joined: number }[]>;
    addRecentRoom(r: { id: string; room_name: string; host_name: string; address: string; code: string }): Promise<boolean>;
    recentMedia(): Promise<{ id: number; file_name: string; duration: number; last_played: number; position: number }[]>;
    removeMedia(id: number): Promise<void>;
    people(): Promise<{ name: string; avatar: string; last_seen: number; times: number }[]>;
    touchPerson(name: string, avatar: string): Promise<void>;
    clearHistory(): Promise<void>;
  };
  media: {
    open(): Promise<OpenedMedia | null>;
    openRecent(id: number): Promise<OpenedMedia>;
    update(id: number, fields: { duration?: number; position?: number }): Promise<void>;
    openSubtitle(): Promise<{ name: string; ext: string; text: string } | null>;
  };
  room: {
    create(opts: { name: string; hostName: string; password?: string; maxParticipants: number; voiceAllowed: boolean; guestControl: boolean; visible: boolean }): Promise<{ room: RoomInfo; port: number; hostKey: string; addresses: string[] }>;
    stop(): Promise<void>;
    status(): Promise<{ room: RoomInfo; port: number; participants: number } | null>;
  };
  discovery: {
    start(): Promise<DiscoveredRoom[]>;
    refresh(): Promise<boolean>;
    findCode(code: string, timeoutMs?: number): Promise<DiscoveredRoom | null>;
    onUpdate(cb: (rooms: DiscoveredRoom[]) => void): () => void;
  };
  online: {
    create(server: string, opts: { name: string; hostName: string; password?: string; maxParticipants: number; voiceAllowed: boolean; guestControl: boolean }): Promise<{ room: RoomInfo; hostKey: string; wsUrl: string }>;
    lookup(server: string, code: string): Promise<{ found: false } | { found: true; wsUrl: string; room: { code: string; name: string; hostName: string; locked: boolean; participants: number; max: number; v: number } }>;
    ping(server: string): Promise<{ ok: boolean; ms: number }>;
  };
  net: {
    probe(host: string, port: number, viaMdns?: boolean): Promise<ProbeResult>;
    resolveRoom(addresses: string[], port: number): Promise<{ ok: true; address: string } | { ok: false; explain: Explain }>;
    diagnostics(): Promise<{ lan: LanAddress[]; port: number; portFree: boolean | null; hosting: { port: number; self: ProbeResult } | null; lanSelf: ProbeResult | null; discovered: number; mdnsEnabled: boolean }>;
  };
  mpv: {
    available(): Promise<{ path: string; version: string | null } | null>;
    pickBinary(): Promise<{ version: string } | null>;
    load(token: string): Promise<boolean>;
    set(name: string, value: string | number | boolean): Promise<boolean>;
    seek(ms: number): Promise<boolean>;
    addSub(): Promise<boolean>;
    position(): Promise<{ positionMs: number | null; snap: MpvSnap } | null>;
    rect(r: { x: number; y: number; width: number; height: number } | null): Promise<void>;
    visible(v: boolean): Promise<void>;
    destroy(): Promise<void>;
    onEvent(cb: (e: { type: 'change' | 'loaded' | 'error' | 'exit'; snap?: MpvSnap; message?: string }) => void): () => void;
  };
  win: {
    toggleFullscreen(): Promise<boolean>;
    setFullscreen(v: boolean): Promise<boolean>;
    titleBar(hidden: boolean): Promise<void>;
    onFullscreen(cb: (v: boolean) => void): () => void;
  };
  openExternal(url: string): Promise<void>;
}

declare global {
  interface Window {
    svw: Api;
  }
}

export const api: Api = window.svw;
export type { MediaInfo };

/** Clean up Electron's "Error invoking remote method 'x': Error: msg" wrapper. */
export function errMsg(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}
