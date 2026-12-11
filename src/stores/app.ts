import { create } from 'zustand';
import { api } from '../lib/api';

export type Route = 'home' | 'create' | 'join' | 'watch' | 'library' | 'friends' | 'settings' | 'about';
export type SettingsTab = 'general' | 'video' | 'audio' | 'network' | 'chat';

export interface Settings {
  theme: 'cinema' | 'oled';
  openAtStart: 'home' | 'join';
  notifications: boolean;
  messageSounds: boolean;
  reactions: boolean;
  engine: 'html5' | 'mpv';
  hwAccel: boolean;
  hwdec: 'auto-safe' | 'auto' | 'no';
  aspect: 'auto' | '16:9' | '4:3' | '21:9' | 'fill';
  micId: string;
  speakerId: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  sensitivity: number;
  voiceVolume: number;
  movieVolume: number;
  audioDelay: number;
  pushToTalk: boolean;
  pttKey: string;
  lanDiscovery: boolean;
  onlineServer: string;
  turnUrl: string;
  turnUser: string;
  turnPass: string;
  port: number;
  driftDeadband: number;
  driftSubtle: number;
  driftStrong: number;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'cinema',
  openAtStart: 'home',
  notifications: true,
  messageSounds: true,
  reactions: true,
  engine: 'html5',
  hwAccel: true,
  hwdec: 'auto-safe',
  aspect: 'auto',
  micId: '',
  speakerId: '',
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  sensitivity: 0.5,
  voiceVolume: 1,
  movieVolume: 1,
  audioDelay: 0,
  pushToTalk: false,
  pttKey: 'KeyV',
  lanDiscovery: true,
  onlineServer: 'https://sv-watcher-relay.onrender.com',
  turnUrl: '',
  turnUser: '',
  turnPass: '',
  port: 47820,
  driftDeadband: 40,
  driftSubtle: 120,
  driftStrong: 300,
};

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  title: string;
  detail?: string;
}

interface AppState {
  ready: boolean;
  route: Route;
  settingsTab: SettingsTab;
  profile: { id: string; username: string; avatar: string } | null;
  settings: Settings;
  version: string;
  toasts: Toast[];
  init(): Promise<void>;
  go(r: Route, tab?: SettingsTab): void;
  setProfile(name: string, avatar: string): Promise<void>;
  set<K extends keyof Settings>(k: K, v: Settings[K]): void;
  toast(t: Omit<Toast, 'id'>): void;
  dismiss(id: number): void;
}

let toastId = 0;

export const useApp = create<AppState>((set, get) => ({
  ready: false,
  route: 'home',
  settingsTab: 'general',
  profile: null,
  settings: DEFAULT_SETTINGS,
  version: '',
  toasts: [],
  async init() {
    const [profile, saved, info] = await Promise.all([api.db.getProfile(), api.db.getSettings(), api.app.info()]);
    const settings = { ...DEFAULT_SETTINGS, ...(saved as Partial<Settings>) };
    set({ profile, settings, version: info.version, ready: true, route: settings.openAtStart === 'join' ? 'join' : 'home' });
  },
  go(route, tab) {
    set({ route, ...(tab ? { settingsTab: tab } : {}) });
  },
  async setProfile(name, avatar) {
    const profile = await api.db.setProfile(name, avatar);
    set({ profile });
  },
  set(k, v) {
    set({ settings: { ...get().settings, [k]: v } });
    void api.db.setSetting(k, v);
  },
  toast(t) {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { ...t, id }].slice(-4) });
    setTimeout(() => get().dismiss(id), t.kind === 'error' ? 7000 : 4000);
  },
  dismiss(id) {
    set({ toasts: get().toasts.filter((x) => x.id !== id) });
  },
}));
