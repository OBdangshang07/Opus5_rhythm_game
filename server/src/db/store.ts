import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { DB_FILE } from '../config.js';
import { EMPTY_DB, type DbShape } from './schema.js';

/**
 * Embedded JSON document store.
 *
 * Why not SQLite/Postgres? The whole point of this repo is `npm install && npm run dev`
 * on any machine (including Windows without a C++ toolchain), so there are zero native
 * dependencies. Writes are debounced and atomic (tmp file + rename), which is durable
 * enough for a game leaderboard. Everything goes through the `Collection` API below, so
 * swapping in a real database means reimplementing this one file.
 */
class Collection<T extends { id: string }> {
  constructor(
    private readonly getArr: () => T[],
    private readonly markDirty: () => void,
  ) {}

  all(): readonly T[] {
    return this.getArr();
  }

  /** Ids are the primary key: inserting a duplicate is a programming error, not a merge. */
  insert(doc: T): T {
    if (this.getArr().some((d) => d.id === doc.id)) {
      throw new Error(`duplicate id "${doc.id}" in collection`);
    }
    this.getArr().push(doc);
    this.markDirty();
    return doc;
  }

  /** Insert, or replace the existing document with the same id. */
  upsert(doc: T): T {
    const arr = this.getArr();
    const i = arr.findIndex((d) => d.id === doc.id);
    if (i >= 0) arr[i] = doc;
    else arr.push(doc);
    this.markDirty();
    return doc;
  }

  findById(id: string): T | undefined {
    return this.getArr().find((d) => d.id === id);
  }

  findOne(pred: (d: T) => boolean): T | undefined {
    return this.getArr().find(pred);
  }

  filter(pred: (d: T) => boolean): T[] {
    return this.getArr().filter(pred);
  }

  /** Mutate a document in place; the mutation is persisted. */
  update(id: string, patch: (d: T) => void): T | undefined {
    const doc = this.findById(id);
    if (!doc) return undefined;
    patch(doc);
    this.markDirty();
    return doc;
  }

  remove(id: string): boolean {
    const arr = this.getArr();
    const i = arr.findIndex((d) => d.id === id);
    if (i < 0) return false;
    arr.splice(i, 1);
    this.markDirty();
    return true;
  }

  removeWhere(pred: (d: T) => boolean): number {
    const arr = this.getArr();
    let n = 0;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (pred(arr[i])) {
        arr.splice(i, 1);
        n++;
      }
    }
    if (n) this.markDirty();
    return n;
  }

  /** Persist an ad-hoc mutation done directly on a document reference. */
  touch(): void {
    this.markDirty();
  }
}

class Store {
  private data: DbShape = structuredClone(EMPTY_DB);
  private dirty = false;
  private saving = false;
  private timer: NodeJS.Timeout | null = null;

  readonly users = new Collection<DbShape['users'][number]>(
    () => this.data.users,
    () => this.markDirty(),
  );
  readonly charts = new Collection<DbShape['charts'][number]>(
    () => this.data.charts,
    () => this.markDirty(),
  );
  readonly scores = new Collection<DbShape['scores'][number]>(
    () => this.data.scores,
    () => this.markDirty(),
  );
  readonly replays = new Collection<DbShape['replays'][number]>(
    () => this.data.replays,
    () => this.markDirty(),
  );
  readonly friendships = new Collection<DbShape['friendships'][number]>(
    () => this.data.friendships,
    () => this.markDirty(),
  );

  load(): void {
    if (!fs.existsSync(DB_FILE)) {
      this.data = structuredClone(EMPTY_DB);
      this.markDirty();
      return;
    }
    // Only an unreadable or unparseable file is treated as corrupt. Everything after the
    // parse is our own code — a bug there must surface, not silently rename the user's
    // database away and start from empty.
    let parsed: Partial<DbShape>;
    try {
      parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) as Partial<DbShape>;
    } catch (err) {
      const backup = `${DB_FILE}.corrupt-${Date.now()}`;
      console.error(`[db] failed to parse ${DB_FILE}, moving it to ${backup}`, err);
      try {
        fs.renameSync(DB_FILE, backup);
      } catch {
        /* ignore */
      }
      this.data = structuredClone(EMPTY_DB);
      this.markDirty();
      return;
    }

    this.data = { ...structuredClone(EMPTY_DB), ...parsed };
    this.dedupe();
  }

  /**
   * Repairs a file written by an older build that permitted duplicate ids. The newest
   * copy wins, matching what `findById` would previously have shadowed.
   */
  private dedupe(): void {
    const keys = ['users', 'charts', 'scores', 'replays', 'friendships'] as const;
    let removed = 0;
    for (const key of keys) {
      const arr = this.data[key] as { id: string }[];
      if (!Array.isArray(arr)) continue;
      const byId = new Map<string, { id: string }>();
      for (const doc of arr) byId.set(doc.id, doc);
      if (byId.size !== arr.length) {
        removed += arr.length - byId.size;
        (this.data[key] as { id: string }[]) = [...byId.values()];
      }
    }
    if (removed > 0) {
      console.warn(`[db] removed ${removed} duplicate record(s) while loading`);
      this.markDirty();
    }
  }

  private markDirty(): void {
    this.dirty = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 250);
  }

  async flush(): Promise<void> {
    if (!this.dirty || this.saving) return;
    this.saving = true;
    this.dirty = false;
    const tmp = `${DB_FILE}.tmp`;
    try {
      await fsp.mkdir(path.dirname(DB_FILE), { recursive: true });
      await fsp.writeFile(tmp, JSON.stringify(this.data), 'utf8');
      await fsp.rename(tmp, DB_FILE);
    } catch (err) {
      this.dirty = true;
      console.error('[db] write failed', err);
    } finally {
      this.saving = false;
    }
  }

  flushSync(): void {
    if (!this.dirty) return;
    try {
      const tmp = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data), 'utf8');
      fs.renameSync(tmp, DB_FILE);
      this.dirty = false;
    } catch (err) {
      console.error('[db] sync write failed', err);
    }
  }

  /** Read a top-level scalar (used for the built-in content revision marker). */
  meta<K extends keyof DbShape>(key: K): DbShape[K] {
    return this.data[key];
  }

  setMeta<K extends keyof DbShape>(key: K, value: DbShape[K]): void {
    this.data[key] = value;
    this.markDirty();
  }

  stats() {
    return {
      users: this.data.users.length,
      charts: this.data.charts.length,
      scores: this.data.scores.length,
      replays: this.data.replays.length,
    };
  }
}

export const db = new Store();
db.load();

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    db.flushSync();
    process.exit(0);
  });
}
process.on('exit', () => db.flushSync());
