import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import * as actions from './actions';
import { db } from './db';
import { logSynced, readData, redo, undo } from './history';
import { fingerprint } from './sync/merge';

const log = () => db.history.toArray();
const snapshot = async () => fingerprint(await readData());

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

async function setup() {
  const checking = await actions.createAccount('Checking', 'checking', 100000, '2026-01-01');
  const savings = await actions.createAccount('Savings', 'savings', 0, '2026-01-01');
  await actions.addGroup('Needs');
  const groupId = (await db.groups.toArray())[0].id;
  const groceries = await actions.addCategory(groupId, 'Groceries');
  return { checking, savings, groupId, groceries };
}

describe('changelog, undo and redo', () => {
  it('logs one entry per action, in plain English', async () => {
    const { groceries } = await setup();
    await actions.setAssigned('2026-01', groceries, 5000);
    const entries = await log();
    expect(entries.map((e) => e.label)).toEqual(['Added account', 'Added account', 'Added category group', 'Added category', 'Changed assigned amount']);
    expect(entries.at(-1)!.details).toEqual(['Assigned to Groceries (January 2026): $0.00 → $50.00']);
  });

  it('does not log actions that change nothing', async () => {
    const { groceries } = await setup();
    const count = await db.history.count();
    await actions.setAssigned('2026-01', groceries, 0);
    await actions.updateCategory(groceries, { name: 'Groceries' });
    expect(await db.history.count()).toBe(count);
  });

  it('undoes and redoes both sides of a transfer together', async () => {
    const { checking, savings } = await setup();
    const empty = await snapshot();
    await actions.saveTransaction({ accountId: checking, date: '2026-01-05', payee: '', categoryId: null, amount: -2500, transferAccountId: savings });
    const withTransfer = await snapshot();
    expect(await undo()).toEqual({ ok: true, label: 'Added transaction' });
    expect(await snapshot()).toBe(empty);
    expect(await redo()).toEqual({ ok: true, label: 'Added transaction' });
    expect(await snapshot()).toBe(withTransfer);
  });

  it('restores everything removed by deleting a group', async () => {
    const { checking, groupId, groceries } = await setup();
    await actions.saveTransaction({ accountId: checking, date: '2026-01-05', payee: 'Market', categoryId: groceries, amount: -2500 });
    await actions.setAssigned('2026-01', groceries, 5000);
    const before = await snapshot();
    const count = await db.history.count();
    await actions.deleteGroup(groupId);
    expect(await db.history.count()).toBe(count + 1);
    expect((await log()).at(-1)!.details).toContain('Deleted category: Groceries (in Needs)');
    await undo();
    expect(await snapshot()).toBe(before);
  });

  it('steps back through several changes and forward again in order', async () => {
    const { groceries } = await setup();
    const assigned = async () => (await db.assignments.get(`2026-01:${groceries}`))?.amount ?? 0;
    await actions.setAssigned('2026-01', groceries, 100);
    await actions.setAssigned('2026-01', groceries, 200);
    await actions.setAssigned('2026-01', groceries, 300);
    await undo();
    await undo();
    expect(await assigned()).toBe(100);
    await redo();
    expect(await assigned()).toBe(200);
    await redo();
    expect(await assigned()).toBe(300);
    expect(await redo()).toBeNull();
  });

  it('a new change drops redo but keeps the undone change in the log', async () => {
    const { groceries } = await setup();
    await actions.setAssigned('2026-01', groceries, 100);
    await undo();
    await actions.setAssigned('2026-01', groceries, 700);
    expect(await redo()).toBeNull();
    expect((await log()).slice(-2).map((e) => e.state)).toEqual(['dropped', 'done']);
  });

  it('can undo deleting all data', async () => {
    await setup();
    const before = await snapshot();
    await actions.clearAll();
    await undo();
    expect(await snapshot()).toBe(before);
  });

  it('never overwrites a record that changed outside the history', async () => {
    const { groceries } = await setup();
    await actions.setAssigned('2026-01', groceries, 100);
    const before = await readData();
    await db.assignments.update(`2026-01:${groceries}`, { amount: 999 });
    await logSynced(before, await readData());
    expect(await undo()).toMatchObject({ ok: false });
    expect((await db.assignments.get(`2026-01:${groceries}`))!.amount).toBe(999);
    expect((await log()).slice(-2).map((e) => e.state)).toEqual(['stale', 'synced']);
    // Older changes can still be undone.
    expect(await undo()).toEqual({ ok: true, label: 'Added category' });
  });

  it('a failed change logs nothing and saves nothing', async () => {
    const { checking } = await setup();
    const before = await snapshot();
    const count = await db.history.count();
    await expect(
      actions.saveTransaction({ accountId: checking, date: '2026-01-05', payee: '', categoryId: null, amount: -1, transferAccountId: 'missing' }),
    ).rejects.toThrow();
    expect(await snapshot()).toBe(before);
    expect(await db.history.count()).toBe(count);
  });
});
