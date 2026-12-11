// Local persistence with SQLite (sql.js: SQLite compiled to WebAssembly, no native rebuild needed for Electron).
import initSqlJs, { type Database } from 'sql.js';
import { readFileSync, existsSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';

const req = createRequire(__filename);

export interface RecentRoom {
  id: string;
  room_name: string;
  host_name: string;
  address: string;
  code: string;
  last_joined: number;
}
export interface RecentMedia {
  id: number;
  file_name: string;
  duration: number;
  last_played: number;
  position: number;
}
export interface RecentPerson {
  name: string;
  avatar: string;
  last_seen: number;
  times: number;
}

export class AppDb {
  private db!: Database;
  private saveTimer: NodeJS.Timeout | null = null;
  constructor(private file: string) {}

  async open() {
    const SQL = await initSqlJs({ wasmBinary: readFileSync(req.resolve('sql.js/dist/sql-wasm.wasm')) as unknown as ArrayBuffer });
    this.db = existsSync(this.file) ? new SQL.Database(readFileSync(this.file)) : new SQL.Database();
    this.db.run(`
      CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL, avatar TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS recent_rooms (id TEXT PRIMARY KEY, room_name TEXT, host_name TEXT, address TEXT, code TEXT, last_joined INTEGER);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS recent_media (id INTEGER PRIMARY KEY AUTOINCREMENT, file_name TEXT, local_path TEXT UNIQUE, duration INTEGER, last_played INTEGER, position INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS recent_participants (name TEXT PRIMARY KEY, avatar TEXT, last_seen INTEGER, times INTEGER DEFAULT 1);
    `);
    this.save(true);
  }

  private all<T>(sql: string, params: (string | number | null)[] = []): T[] {
    const st = this.db.prepare(sql);
    st.bind(params);
    const rows: T[] = [];
    while (st.step()) rows.push(st.getAsObject() as T);
    st.free();
    return rows;
  }
  private run(sql: string, params: (string | number | null)[] = []) {
    this.db.run(sql, params);
    this.save();
  }

  save(now = false) {
    const flush = () => {
      this.saveTimer = null;
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      writeFileSync(tmp, Buffer.from(this.db.export()));
      renameSync(tmp, this.file);
    };
    if (now) return flush();
    if (!this.saveTimer) this.saveTimer = setTimeout(flush, 400);
  }

  // settings
  getSettings(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const r of this.all<{ key: string; value: string }>('SELECT key, value FROM settings')) {
      try {
        out[r.key] = JSON.parse(r.value);
      } catch {
        /* skip */
      }
    }
    return out;
  }
  setSetting(key: string, value: unknown) {
    this.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
  }

  // profile
  getUser(): { id: string; username: string; avatar: string } | null {
    return this.all<{ id: string; username: string; avatar: string }>('SELECT id, username, avatar FROM users LIMIT 1')[0] ?? null;
  }
  setUser(id: string, username: string, avatar: string) {
    this.run('DELETE FROM users');
    this.run('INSERT INTO users(id, username, avatar, created_at) VALUES(?, ?, ?, ?)', [id, username, avatar, Date.now()]);
  }

  // rooms
  addRecentRoom(r: Omit<RecentRoom, 'last_joined'>) {
    this.run('INSERT INTO recent_rooms(id, room_name, host_name, address, code, last_joined) VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_joined = excluded.last_joined, address = excluded.address', [r.id, r.room_name, r.host_name, r.address, r.code, Date.now()]);
    this.run('DELETE FROM recent_rooms WHERE id NOT IN (SELECT id FROM recent_rooms ORDER BY last_joined DESC LIMIT 20)');
  }
  recentRooms(): RecentRoom[] {
    return this.all<RecentRoom>('SELECT * FROM recent_rooms ORDER BY last_joined DESC LIMIT 20');
  }

  // media (paths never leave the main process)
  addRecentMedia(path: string, fileName: string, durationMs: number): number {
    this.run('INSERT INTO recent_media(file_name, local_path, duration, last_played) VALUES(?,?,?,?) ON CONFLICT(local_path) DO UPDATE SET last_played = excluded.last_played, duration = CASE WHEN excluded.duration > 0 THEN excluded.duration ELSE recent_media.duration END', [fileName, path, Math.round(durationMs), Date.now()]);
    return this.all<{ id: number }>('SELECT id FROM recent_media WHERE local_path = ?', [path])[0].id;
  }
  updateMedia(id: number, fields: { duration?: number; position?: number }) {
    if (fields.duration !== undefined) this.run('UPDATE recent_media SET duration = ? WHERE id = ?', [Math.round(fields.duration), id]);
    if (fields.position !== undefined) this.run('UPDATE recent_media SET position = ? WHERE id = ?', [Math.round(fields.position), id]);
  }
  recentMedia(): RecentMedia[] {
    return this.all<RecentMedia>('SELECT id, file_name, duration, last_played, position FROM recent_media ORDER BY last_played DESC LIMIT 50');
  }
  mediaPath(id: number): string | null {
    return this.all<{ local_path: string }>('SELECT local_path FROM recent_media WHERE id = ?', [id])[0]?.local_path ?? null;
  }
  removeMedia(id: number) {
    this.run('DELETE FROM recent_media WHERE id = ?', [id]);
  }

  // people
  touchPerson(name: string, avatar: string) {
    this.run('INSERT INTO recent_participants(name, avatar, last_seen, times) VALUES(?,?,?,1) ON CONFLICT(name) DO UPDATE SET last_seen = excluded.last_seen, avatar = excluded.avatar, times = recent_participants.times + 1', [name, avatar, Date.now()]);
  }
  people(): RecentPerson[] {
    return this.all<RecentPerson>('SELECT * FROM recent_participants ORDER BY last_seen DESC LIMIT 100');
  }
  clearHistory() {
    this.run('DELETE FROM recent_rooms');
    this.run('DELETE FROM recent_media');
    this.run('DELETE FROM recent_participants');
  }
}
