import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_ID,
  createBudget,
  currentBudget,
  dbName,
  driveFileName,
  idFromDriveFileName,
  listBudgets,
  removeFromList,
  renameBudget,
  setCurrentBudget,
  uniqueName,
} from './budgets';

function fakeStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', fakeStorage());
  vi.stubGlobal('sessionStorage', fakeStorage());
});

describe('budgets', () => {
  it('starts with one budget that uses the original database and Drive file', () => {
    expect(listBudgets()).toEqual([{ id: DEFAULT_ID, name: 'My Budget' }]);
    expect(currentBudget().id).toBe(DEFAULT_ID);
    expect(dbName(DEFAULT_ID)).toBe('budget-app');
    expect(driveFileName(DEFAULT_ID)).toBe('budget-sync.json');
  });

  it('gives every new budget its own database and Drive file', () => {
    const a = createBudget('Business');
    const b = createBudget('Household');
    const ids = [DEFAULT_ID, a.id, b.id];
    expect(new Set(ids.map(dbName)).size).toBe(3);
    expect(new Set(ids.map(driveFileName)).size).toBe(3);
    for (const id of ids) expect(idFromDriveFileName(driveFileName(id))).toBe(id);
    expect(idFromDriveFileName('something-else.json')).toBeNull();
  });

  it('keeps the first budget when another is added, and remembers the open one', () => {
    const a = createBudget('Business');
    expect(listBudgets().map((x) => x.name)).toEqual(['My Budget', 'Business']);
    setCurrentBudget(a.id);
    expect(currentBudget()).toEqual(a);
  });

  it('rejects blank and duplicate names', () => {
    createBudget('Business');
    expect(() => createBudget('  ')).toThrow(/name/);
    expect(() => createBudget('business')).toThrow(/already/);
    expect(() => renameBudget(DEFAULT_ID, 'Business')).toThrow(/already/);
    renameBudget(DEFAULT_ID, 'MY BUDGET'); // changing only the capitals of its own name is fine
    expect(uniqueName('Business')).toBe('Business (2)');
  });

  it("won't remove the open budget (which also protects the last one)", () => {
    expect(() => removeFromList(DEFAULT_ID)).toThrow();
    const a = createBudget('Business');
    removeFromList(a.id);
    expect(listBudgets()).toHaveLength(1);
  });

  it('keeps data in separate databases', async () => {
    const open = async (id: string) => {
      const d = new Dexie(dbName(id));
      d.version(1).stores({ accounts: 'id' });
      await d.open();
      return d;
    };
    const first = await open(DEFAULT_ID);
    const second = await open(createBudget('Business').id);
    await first.table('accounts').add({ id: 'a' });
    expect(await second.table('accounts').count()).toBe(0);
    second.close();
    await Dexie.delete(second.name);
    expect(await first.table('accounts').count()).toBe(1);
    first.close();
  });
});
