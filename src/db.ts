import Dexie, { type Table } from 'dexie';
import { useLiveQuery } from 'dexie-react-hooks';
import { OPEN_BUDGET_ID, dbName } from './budgets';
import type { HistoryEntry } from './history';
import type { Account, Assignment, BudgetData, Category, CategoryGroup, Transaction } from './types';

class BudgetDB extends Dexie {
  accounts!: Table<Account, string>;
  groups!: Table<CategoryGroup, string>;
  categories!: Table<Category, string>;
  transactions!: Table<Transaction, string>;
  assignments!: Table<Assignment, string>;
  /** Device-local settings (sync config, last synced snapshot). Never synced or exported. */
  meta!: Table<{ key: string }, string>;

  /** The changelog, used for undo/redo. Device-local, like meta. */
  history!: Table<HistoryEntry, number>;

  constructor() {
    // One database per budget; see budgets.ts.
    super(dbName(OPEN_BUDGET_ID));
    this.version(1).stores({
      accounts: 'id, sortOrder',
      groups: 'id, sortOrder',
      categories: 'id, groupId, linkedAccountId',
      transactions: 'id, accountId, date, transferPairId, importId',
      assignments: 'id, month, categoryId',
    });
    this.version(2).stores({ meta: 'key' });
    this.version(3).stores({ history: '++seq, state' });
  }
}

export const db = new BudgetDB();

/** Live snapshot of everything; re-renders on any change. Undefined while loading. */
export function useBudgetData(): BudgetData | undefined {
  return useLiveQuery(async () => {
    const [accounts, groups, categories, transactions, assignments] = await Promise.all([
      db.accounts.orderBy('sortOrder').toArray(),
      db.groups.orderBy('sortOrder').toArray(),
      db.categories.toArray(),
      db.transactions.toArray(),
      db.assignments.toArray(),
    ]);
    categories.sort((a, b) => a.sortOrder - b.sortOrder);
    return { accounts, groups, categories, transactions, assignments };
  });
}
