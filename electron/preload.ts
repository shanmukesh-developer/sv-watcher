// Secure bridge: only these named functions reach the renderer. No Node APIs, no raw ipcRenderer.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

const invoke = (ch: string, ...args: unknown[]) => ipcRenderer.invoke(ch, ...args);
function on(ch: string, cb: (payload: unknown) => void) {
  const fn = (_e: IpcRendererEvent, p: unknown) => cb(p);
  ipcRenderer.on(ch, fn);
  return () => ipcRenderer.removeListener(ch, fn);
}

const api = {
  app: { info: () => invoke('app:info') },
  db: {
    getProfile: () => invoke('db:getProfile'),
    setProfile: (name: string, avatar: string) => invoke('db:setProfile', name, avatar),
    getSettings: () => invoke('db:getSettings'),
    setSetting: (key: string, value: unknown) => invoke('db:setSetting', key, value),
    recentRooms: () => invoke('db:recentRooms'),
    addRecentRoom: (r: unknown) => invoke('db:addRecentRoom', r),
    recentMedia: () => invoke('db:recentMedia'),
    removeMedia: (id: number) => invoke('db:removeMedia', id),
    people: () => invoke('db:people'),
    touchPerson: (name: string, avatar: string) => invoke('db:touchPerson', name, avatar),
    clearHistory: () => invoke('db:clearHistory'),
  },
  media: {
    open: () => invoke('media:open'),
    openRecent: (id: number) => invoke('media:openRecent', id),
    update: (id: number, fields: { duration?: number; position?: number }) => invoke('media:update', id, fields),
    openSubtitle: () => invoke('media:openSubtitle'),
    e2eOpen: (p: string) => invoke('media:e2eOpen', p),
  },
  room: {
    create: (opts: unknown) => invoke('room:create', opts),
    stop: () => invoke('room:stop'),
    status: () => invoke('room:status'),
  },
  discovery: {
    start: () => invoke('discovery:start'),
    refresh: () => invoke('discovery:refresh'),
    findCode: (code: string, timeoutMs?: number) => invoke('discovery:findCode', code, timeoutMs),
    onUpdate: (cb: (rooms: unknown) => void) => on('discovery:update', cb),
  },
  online: {
    create: (server: string, opts: unknown) => invoke('online:create', server, opts),
    lookup: (server: string, code: string) => invoke('online:lookup', server, code),
    ping: (server: string) => invoke('online:ping', server),
  },
  net: {
    probe: (host: string, port: number, viaMdns?: boolean) => invoke('net:probe', host, port, !!viaMdns),
    resolveRoom: (addresses: string[], port: number) => invoke('net:resolveRoom', addresses, port),
    diagnostics: () => invoke('net:diagnostics'),
  },
  mpv: {
    available: () => invoke('mpv:available'),
    pickBinary: () => invoke('mpv:pickBinary'),
    load: (token: string) => invoke('mpv:load', token),
    set: (name: string, value: string | number | boolean) => invoke('mpv:set', name, value),
    seek: (ms: number) => invoke('mpv:seek', ms),
    addSub: () => invoke('mpv:addSub'),
    position: () => invoke('mpv:position'),
    rect: (r: { x: number; y: number; width: number; height: number } | null) => invoke('mpv:rect', r),
    visible: (v: boolean) => invoke('mpv:visible', v),
    destroy: () => invoke('mpv:destroy'),
    onEvent: (cb: (e: unknown) => void) => on('mpv:event', cb),
  },
  win: {
    toggleFullscreen: () => invoke('window:toggleFullscreen'),
    setFullscreen: (v: boolean) => invoke('window:setFullscreen', v),
    titleBar: (hidden: boolean) => invoke('window:titleBar', hidden),
    onFullscreen: (cb: (v: unknown) => void) => on('window:fullscreen', cb),
  },
  openExternal: (url: string) => invoke('shell:openExternal', url),
};

contextBridge.exposeInMainWorld('svw', api);
export type SvwApi = typeof api;
