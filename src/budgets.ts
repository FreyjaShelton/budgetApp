import { useSyncExternalStore } from 'react';

/**
 * The list of budgets on this device. Each budget has its own IndexedDB database (so its data,
 * changelog and sync settings are completely separate) and its own file in Google Drive.
 * Switching budgets reloads the page, so nothing from one budget is left in memory.
 *
 * The first budget keeps the original database and Drive file names, so data from before there
 * were multiple budgets stays exactly where it was.
 */
export interface BudgetInfo {
  id: string;
  name: string;
}

export const DEFAULT_ID = 'default';
export const DEFAULT_NAME = 'My Budget';
const LIST_KEY = 'budget.list';
const CURRENT_KEY = 'budget.current';

export const dbName = (id: string) => (id === DEFAULT_ID ? 'budget-app' : `budget-app-${id}`);

export const driveFileName = (id: string) => (id === DEFAULT_ID ? 'budget-sync.json' : `budget-sync-${id}.json`);

/** The budget id a Drive file belongs to, or null if it isn't one of ours. */
export function idFromDriveFileName(name: string): string | null {
  if (name === driveFileName(DEFAULT_ID)) return DEFAULT_ID;
  return /^budget-sync-([\w-]+)\.json$/.exec(name)?.[1] ?? null;
}

function read(storage: 'localStorage' | 'sessionStorage', key: string): string | null {
  try {
    return globalThis[storage].getItem(key);
  } catch {
    return null; // storage unavailable
  }
}

export function listBudgets(): BudgetInfo[] {
  try {
    const list = JSON.parse(read('localStorage', LIST_KEY) ?? 'null') as BudgetInfo[] | null;
    if (list?.length) return list;
  } catch {
    /* unreadable list: fall back to the first budget */
  }
  return [{ id: DEFAULT_ID, name: DEFAULT_NAME }];
}

const listeners = new Set<() => void>();

function saveList(list: BudgetInfo[]) {
  localStorage.setItem(LIST_KEY, JSON.stringify(list));
  listeners.forEach((l) => l());
}

/** The budget this tab has open. Each tab remembers its own; new tabs open the last one chosen. */
export function currentBudget(): BudgetInfo {
  const list = listBudgets();
  const id = read('sessionStorage', CURRENT_KEY) ?? read('localStorage', CURRENT_KEY);
  return list.find((b) => b.id === id) ?? list[0];
}

/**
 * The budget this page loaded. The database and the Drive file must both follow this, not
 * currentBudget(): if another tab deletes this budget, currentBudget() moves on to a different
 * one, and syncing would then write this budget's data into that one's file.
 */
export const OPEN_BUDGET_ID = currentBudget().id;

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Changes made in another tab.
  const onStorage = (e: StorageEvent) => {
    if (e.key !== LIST_KEY) return;
    if (!listBudgets().some((b) => b.id === OPEN_BUDGET_ID)) location.reload(); // deleted elsewhere
    else listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** The budgets and the open one. Re-renders when they're added, renamed or deleted. */
export function useBudgets(): { budgets: BudgetInfo[]; open: BudgetInfo } {
  useSyncExternalStore(subscribe, () => JSON.stringify(listBudgets()));
  const budgets = listBudgets();
  return { budgets, open: budgets.find((b) => b.id === OPEN_BUDGET_ID) ?? currentBudget() };
}

export function setCurrentBudget(id: string) {
  localStorage.setItem(CURRENT_KEY, id);
  sessionStorage.setItem(CURRENT_KEY, id);
}

/** Why `name` can't be used for a budget, or null if it can. */
export function nameProblem(name: string, exceptId?: string): string | null {
  const n = name.trim().toLowerCase();
  if (!n) return 'Enter a name for the budget.';
  if (listBudgets().some((b) => b.id !== exceptId && b.name.toLowerCase() === n)) return `You already have a budget called "${name.trim()}".`;
  return null;
}

/** `name`, with a number added if another budget already uses it. */
export function uniqueName(name: string): string {
  const base = name.trim() || 'Budget';
  let candidate = base;
  for (let i = 2; nameProblem(candidate); i++) candidate = `${base} (${i})`;
  return candidate;
}

/** Add a budget to the list. Pass `id` when it already exists in Google Drive. */
export function createBudget(name: string, id: string = crypto.randomUUID()): BudgetInfo {
  const problem = nameProblem(name);
  if (problem) throw new Error(problem);
  if (listBudgets().some((b) => b.id === id)) throw new Error('That budget is already on this device.');
  const budget = { id, name: name.trim() };
  saveList([...listBudgets(), budget]);
  return budget;
}

export function renameBudget(id: string, name: string) {
  const problem = nameProblem(name, id);
  if (problem) throw new Error(problem);
  saveList(listBudgets().map((b) => (b.id === id ? { ...b, name: name.trim() } : b)));
}

/** Take a budget off the list. Its database must be deleted separately. */
export function removeFromList(id: string) {
  if (id === currentBudget().id) throw new Error('Switch to another budget before deleting this one.');
  saveList(listBudgets().filter((b) => b.id !== id));
}

/** Open another budget by reloading the app on it. */
export function switchBudget(id: string, page = '/') {
  setCurrentBudget(id);
  location.hash = `#${page}`;
  location.reload();
}
