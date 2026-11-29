import { db } from './db';
import { describeChanges, type RecordChange } from './lib/describe';
import { TABLES, stableStringify, type TableName } from './sync/merge';
import type { BudgetData } from './types';

/**
 * The changelog, and undo/redo built on it. Every change saves how each affected record looked
 * before and after. The history stays on this device: it isn't synced or included in backups.
 */
export interface HistoryEntry {
  seq?: number;
  at: number;
  label: string;
  details: string[];
  /** What undo/redo applies. Empty for changes that arrived through sync. */
  changes: RecordChange[];
  /**
   * done: in effect. undone: can be redone. dropped: was undone, and can't be redone because a
   * newer change was made. synced: came from another device, so it can't be undone here.
   * stale: couldn't be undone or redone because the records had changed since.
   */
  state: 'done' | 'undone' | 'dropped' | 'synced' | 'stale';
}

const dataTables = () => TABLES.map((t) => db[t]);

export async function readData(): Promise<BudgetData> {
  const [accounts, groups, categories, transactions, assignments] = await Promise.all(TABLES.map((t) => db[t].toArray()));
  return { accounts, groups, categories, transactions, assignments } as BudgetData;
}

export function diffData(before: BudgetData, after: BudgetData): RecordChange[] {
  const out: RecordChange[] = [];
  for (const table of TABLES) {
    const old = new Map((before[table] as { id: string }[]).map((r) => [r.id, r]));
    for (const r of after[table] as { id: string }[]) {
      const o = old.get(r.id);
      old.delete(r.id);
      if (!o || stableStringify(o) !== stableStringify(r)) out.push({ table, id: r.id, before: o, after: r });
    }
    for (const o of old.values()) out.push({ table, id: o.id, before: o });
  }
  return out;
}

/** Run a change to the budget and log it, all or nothing. Don't nest calls. */
export async function record<T>(label: string, change: () => Promise<T>): Promise<T> {
  return db.transaction('rw', [...dataTables(), db.history], async () => {
    const before = await readData();
    const result = await change();
    const after = await readData();
    const changes = diffData(before, after);
    if (changes.length) {
      // A new change ends the chance to redo older ones.
      await db.history.where('state').equals('undone').modify({ state: 'dropped' });
      await db.history.add({ at: Date.now(), label, details: describeChanges(changes, before, after), changes, state: 'done' });
    }
    return result;
  });
}

/** Log changes that arrived through sync. Call inside a transaction that includes db.history. */
export async function logSynced(before: BudgetData, after: BudgetData) {
  const changes = diffData(before, after);
  if (changes.length)
    await db.history.add({ at: Date.now(), label: 'Synced from another device', details: describeChanges(changes, before, after), changes: [], state: 'synced' });
}

/** The change Undo would reverse next. */
export const nextUndo = () => db.history.where('state').equals('done').last();
/** The change Redo would restore next: the most recently undone, which is the oldest of the undone ones. */
export const nextRedo = () => db.history.where('state').equals('undone').first();

export type StepResult = { ok: true; label: string } | { ok: false; message: string } | null;

export const undo = () => step('undo');
export const redo = () => step('redo');

async function step(direction: 'undo' | 'redo'): Promise<StepResult> {
  return db.transaction('rw', [...dataTables(), db.history], async (): Promise<StepResult> => {
    const entry = await (direction === 'undo' ? nextUndo() : nextRedo());
    if (!entry) return null;
    const [from, to] = direction === 'undo' ? (['after', 'before'] as const) : (['before', 'after'] as const);
    const table = (name: TableName) => db.table<{ id: string }, string>(name);

    // Never overwrite something that has changed since (for example, through sync).
    for (const c of entry.changes) {
      const current = await table(c.table).get(c.id);
      if (stableStringify(current) !== stableStringify(c[from])) {
        await db.history.update(entry.seq!, { state: 'stale' });
        return { ok: false, message: `Can't ${direction} "${entry.label}" because it has been changed since.` };
      }
    }
    for (const c of entry.changes) {
      const next = c[to];
      if (next) await table(c.table).put(next);
      else await table(c.table).delete(c.id);
    }
    await db.history.update(entry.seq!, { state: direction === 'undo' ? 'undone' : 'done' });
    return { ok: true, label: entry.label };
  });
}
