// SV Watcher LAN room protocol. Shared by the room server (Electron main) and the client (renderer).
// Every message is JSON: { t: <type>, ...fields }. Everything coming off the wire is validated.

export const PROTOCOL_VERSION = 1;
export const MDNS_SERVICE_TYPE = 'svwatcher';
export const DEFAULT_PORT = 47820;
export const DEFAULT_MAX_PARTICIPANTS = 8;
export const HARD_MAX_PARTICIPANTS = 16;
export const MAX_CHAT_LENGTH = 500;
export const MAX_NAME_LENGTH = 32;

export type CompatStatus = 'matched' | 'potential_mismatch' | 'incompatible' | 'no_media' | 'reference';

export interface MediaInfo {
  fingerprint: string; // sampled SHA-256 (see electron/services/fingerprint.ts)
  fileName: string; // shown to others; never the local path
  fileSize: number;
  durationMs: number;
  width?: number;
  height?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioTracks?: number;
  subtitleTracks?: number;
}

/** Authoritative playback state. At server time `anchorServerMs` the position was `anchorPositionMs`. */
export interface PlaybackState {
  version: number;
  seq: number;
  playing: boolean;
  rate: number;
  anchorServerMs: number;
  anchorPositionMs: number;
  lastCommand: CommandType;
  issuedBy: string;
}

export type CommandType = 'PLAY' | 'PAUSE' | 'SEEK' | 'RESUME' | 'SPEED_CHANGE' | 'INIT';

export interface Participant {
  id: string;
  name: string;
  avatar: string; // single emoji or 1-2 letters
  isHost: boolean;
  connected: boolean;
  voice: { enabled: boolean; muted: boolean };
  media: MediaInfo | null;
  compat: CompatStatus;
  sync: { driftMs: number | null; rttMs: number | null };
}

export interface RoomInfo {
  id: string;
  code: string;
  name: string;
  hostName: string;
  locked: boolean;
  maxParticipants: number;
  voiceAllowed: boolean;
  guestControl: boolean;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  kind: 'user' | 'system';
  from: string | null;
  fromName: string;
  avatar: string;
  text: string;
  at: number;
}

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'WRONG_PASSWORD'
  | 'ROOM_FULL'
  | 'VERSION_MISMATCH'
  | 'NOT_ALLOWED'
  | 'RATE_LIMITED'
  | 'ROOM_ENDED'
  | 'INCOMPATIBLE_MEDIA';

// ---------- client -> server ----------
export type ClientMsg =
  | { t: 'hello'; v: number; name: string; avatar: string; password?: string; resumeToken?: string; hostKey?: string }
  | { t: 'ping'; id: number; c0: number }
  | { t: 'control'; cmd: 'PLAY' | 'PAUSE' | 'SEEK' | 'SPEED_CHANGE'; positionMs: number; rate?: number }
  | { t: 'seek_request'; positionMs: number }
  | { t: 'report'; positionMs: number; playing: boolean; driftMs: number | null; rttMs: number | null }
  | { t: 'media'; media: MediaInfo | null }
  | { t: 'chat'; text: string }
  | { t: 'reaction'; emoji: string }
  | { t: 'voice'; enabled: boolean; muted: boolean }
  | { t: 'signal'; to: string; data: SignalData }
  | { t: 'room_settings'; guestControl?: boolean }
  | { t: 'kick'; id: string }
  | { t: 'end' };

export type SignalData =
  | { kind: 'description'; description: { type: 'offer' | 'answer'; sdp: string } }
  | { kind: 'candidate'; candidate: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } | null };

// ---------- server -> client ----------
export type ServerMsg =
  | { t: 'welcome'; you: string; resumeToken: string; room: RoomInfo; participants: Participant[]; state: PlaybackState; chat: ChatMessage[]; reference: MediaInfo | null; serverMs: number }
  | { t: 'error'; code: ErrorCode; message: string; fatal: boolean }
  | { t: 'pong'; id: number; c0: number; s1: number; s2: number }
  | { t: 'state'; state: PlaybackState; serverMs: number }
  | { t: 'participants'; participants: Participant[]; reference: MediaInfo | null }
  | { t: 'chat'; message: ChatMessage }
  | { t: 'reaction'; from: string; emoji: string }
  | { t: 'seek_request'; from: string; fromName: string; positionMs: number }
  | { t: 'signal'; from: string; data: SignalData }
  | { t: 'room'; room: RoomInfo }
  | { t: 'kicked' }
  | { t: 'ended'; reason: string };

// ---------------- validation helpers ----------------
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown, max = 10_000): v is string => typeof v === 'string' && v.length <= max;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

// Strip control characters (keep newlines/tabs out too) and bidi overrides.
export function sanitizeText(s: string, max: number): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export const ALLOWED_REACTIONS = ['😂', '😮', '😍', '🔥', '👏', '😢', '😱', '💀', '❤️', '👀'] as const;

function validMedia(m: unknown): m is MediaInfo {
  if (!isObj(m)) return false;
  return (
    isStr(m.fingerprint, 128) &&
    isStr(m.fileName, 512) &&
    isNum(m.fileSize) && m.fileSize >= 0 &&
    isNum(m.durationMs) && m.durationMs >= 0 &&
    (m.width === undefined || isNum(m.width)) &&
    (m.height === undefined || isNum(m.height)) &&
    (m.fps === undefined || isNum(m.fps)) &&
    (m.videoCodec === undefined || isStr(m.videoCodec, 64)) &&
    (m.audioCodec === undefined || isStr(m.audioCodec, 64)) &&
    (m.audioTracks === undefined || isNum(m.audioTracks)) &&
    (m.subtitleTracks === undefined || isNum(m.subtitleTracks))
  );
}

function validSignal(d: unknown): d is SignalData {
  if (!isObj(d)) return false;
  if (d.kind === 'description') {
    const desc = d.description;
    return isObj(desc) && (desc.type === 'offer' || desc.type === 'answer') && isStr(desc.sdp, 100_000);
  }
  if (d.kind === 'candidate') {
    const c = d.candidate;
    if (c === null) return true;
    return isObj(c) && isStr(c.candidate, 2_000) && (c.sdpMid === null || isStr(c.sdpMid, 64)) && (c.sdpMLineIndex === null || isNum(c.sdpMLineIndex));
  }
  return false;
}

/** Parse and validate a raw client frame. Returns null when invalid. */
export function parseClientMsg(raw: string): ClientMsg | null {
  if (raw.length > 200_000) return null;
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(m) || typeof m.t !== 'string') return null;
  switch (m.t) {
    case 'hello':
      if (!isNum(m.v) || !isStr(m.name, 200) || !isStr(m.avatar, 16)) return null;
      if (m.password !== undefined && !isStr(m.password, 200)) return null;
      if (m.resumeToken !== undefined && !isStr(m.resumeToken, 128)) return null;
      if (m.hostKey !== undefined && !isStr(m.hostKey, 128)) return null;
      return m as ClientMsg;
    case 'ping':
      return isNum(m.id) && isNum(m.c0) ? (m as ClientMsg) : null;
    case 'control':
      if (!['PLAY', 'PAUSE', 'SEEK', 'SPEED_CHANGE'].includes(m.cmd as string)) return null;
      if (!isNum(m.positionMs) || m.positionMs < 0) return null;
      if (m.rate !== undefined && (!isNum(m.rate) || m.rate < 0.25 || m.rate > 4)) return null;
      return m as ClientMsg;
    case 'seek_request':
      return isNum(m.positionMs) && m.positionMs >= 0 ? (m as ClientMsg) : null;
    case 'report':
      return isNum(m.positionMs) && isBool(m.playing) && (m.driftMs === null || isNum(m.driftMs)) && (m.rttMs === null || isNum(m.rttMs)) ? (m as ClientMsg) : null;
    case 'media':
      return m.media === null || validMedia(m.media) ? (m as ClientMsg) : null;
    case 'chat':
      return isStr(m.text, 2_000) ? (m as ClientMsg) : null;
    case 'reaction':
      return isStr(m.emoji, 16) && (ALLOWED_REACTIONS as readonly string[]).includes(m.emoji) ? (m as ClientMsg) : null;
    case 'voice':
      return isBool(m.enabled) && isBool(m.muted) ? (m as ClientMsg) : null;
    case 'signal':
      return isStr(m.to, 64) && validSignal(m.data) ? (m as ClientMsg) : null;
    case 'room_settings':
      return m.guestControl === undefined || isBool(m.guestControl) ? (m as ClientMsg) : null;
    case 'kick':
      return isStr(m.id, 64) ? (m as ClientMsg) : null;
    case 'end':
      return m as ClientMsg;
    default:
      return null;
  }
}

/** Light validation for server frames on the client side (the host could be anyone on the LAN). */
export function parseServerMsg(raw: string): ServerMsg | null {
  if (raw.length > 5_000_000) return null;
  try {
    const m = JSON.parse(raw);
    if (!isObj(m) || typeof m.t !== 'string') return null;
    return m as ServerMsg;
  } catch {
    return null;
  }
}

// ---------------- compatibility ----------------
export const COMPAT_DURATION_TOLERANCE_MS = 2_000;

export function compareMedia(reference: MediaInfo | null, mine: MediaInfo | null): CompatStatus {
  if (!mine) return 'no_media';
  if (!reference) return 'potential_mismatch';
  if (reference.fingerprint === mine.fingerprint && reference.fileSize === mine.fileSize) return 'matched';
  const dd = Math.abs(reference.durationMs - mine.durationMs);
  if (reference.durationMs > 0 && mine.durationMs > 0 && dd > COMPAT_DURATION_TOLERANCE_MS) return 'incompatible';
  return 'potential_mismatch';
}

// ---------------- room codes ----------------
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L
export function makeRoomCode(rand: (n: number) => number): string {
  let s = '';
  for (let i = 0; i < 6; i++) s += CODE_ALPHABET[rand(CODE_ALPHABET.length)];
  return s;
}
export function normalizeRoomCode(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
}
export function isValidRoomCode(s: string): boolean {
  return /^[A-Z0-9]{6}$/.test(s) && [...s].every((c) => CODE_ALPHABET.includes(c));
}
