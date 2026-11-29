import { RTA, type Account, type Assignment, type BudgetData, type Category, type CategoryGroup, type Target, type Transaction } from '../types';
import { formatMoney } from './money';
import { formatDate, formatMonth } from './month';

/** One record before and after a change. No `before` = added; no `after` = deleted. */
export interface RecordChange {
  table: keyof BudgetData;
  id: string;
  before?: { id: string };
  after?: { id: string };
}

/**
 * Plain-English lines for the changelog. Names are looked up in both snapshots, so things that
 * were just deleted (or just created) still show their names. The text is saved with the entry,
 * so it stays correct even if something is renamed later.
 */
export function describeChanges(changes: RecordChange[], before: BudgetData, after: BudgetData): string[] {
  const lookup = <T extends { id: string }>(a: T[], b: T[]) => new Map([...a, ...b].map((r) => [r.id, r]));
  const accounts = lookup(before.accounts, after.accounts);
  const groups = lookup(before.groups, after.groups);
  const categories = lookup(before.categories, after.categories);

  const accountName = (id?: string) => accounts.get(id ?? '')?.name ?? 'unknown account';
  const groupName = (id?: string) => groups.get(id ?? '')?.name ?? 'unknown group';
  const categoryName = (id: string | null | undefined) => (id === RTA ? 'Ready to Assign' : id ? (categories.get(id)?.name ?? 'unknown category') : 'no category');
  const txnCategory = (t: Transaction) =>
    t.splits?.length ? `split (${t.splits.map((s) => `${categoryName(s.categoryId)} ${formatMoney(s.amount)}`).join(', ')})` : categoryName(t.categoryId);

  /** "field: old → new" for each pair that differs. */
  const diffs = (pairs: [string, string, string][]) =>
    pairs
      .filter(([, a, b]) => a !== b)
      .map(([field, a, b]) => `${field}: ${a} → ${b}`)
      .join('; ');

  return changes.map(({ table, before: b, after: a }) => {
    const verb = !b ? 'Added' : !a ? 'Deleted' : 'Changed';
    const rec = (a ?? b)!;

    if (table === 'assignments') {
      const r = rec as Assignment;
      const amount = (x?: { id: string }) => formatMoney((x as Assignment | undefined)?.amount ?? 0);
      return `Assigned to ${categoryName(r.categoryId)} (${formatMonth(r.month)}): ${amount(b)} → ${amount(a)}`;
    }

    if (table === 'transactions') {
      const t = rec as Transaction;
      const summary = `${formatDate(t.date)}, ${t.payee || 'no payee'}, ${formatMoney(t.amount)}`;
      if (!b || !a) return `${verb} transaction: ${summary} in ${accountName(t.accountId)} (${txnCategory(t)})`;
      const o = b as Transaction;
      const n = a as Transaction;
      const what = diffs([
        ['date', formatDate(o.date), formatDate(n.date)],
        ['payee', o.payee, n.payee],
        ['amount', formatMoney(o.amount), formatMoney(n.amount)],
        ['account', accountName(o.accountId), accountName(n.accountId)],
        ['category', txnCategory(o), txnCategory(n)],
        ['memo', o.memo || 'none', n.memo || 'none'],
        ['status', o.cleared, n.cleared],
        ['flag', o.flag || 'none', n.flag || 'none'],
      ]);
      return `Changed transaction (${summary}) ${what || 'details updated'}`;
    }

    if (table === 'categories') {
      const c = rec as Category;
      if (!b || !a) return `${verb} category: ${c.name} (in ${groupName(c.groupId)})`;
      const o = b as Category;
      const n = a as Category;
      const what = diffs([
        ['name', o.name, n.name],
        ['group', groupName(o.groupId), groupName(n.groupId)],
        ['target', describeTarget(o.target), describeTarget(n.target)],
        ['note', o.note || 'none', n.note || 'none'],
        ['hidden', yesNo(o.hidden), yesNo(n.hidden)],
        ['position', String(o.sortOrder + 1), String(n.sortOrder + 1)],
      ]);
      return `Changed category ${o.name}: ${what || 'details updated'}`;
    }

    if (table === 'groups') {
      const g = rec as CategoryGroup;
      if (!b || !a) return `${verb} category group: ${g.name}`;
      const o = b as CategoryGroup;
      const n = a as CategoryGroup;
      const what = diffs([
        ['name', o.name, n.name],
        ['hidden', yesNo(o.hidden), yesNo(n.hidden)],
        ['position', String(o.sortOrder + 1), String(n.sortOrder + 1)],
      ]);
      return `Changed category group ${o.name}: ${what || 'details updated'}`;
    }

    const acct = rec as Account;
    if (!b || !a) return `${verb} account: ${acct.name}`;
    const o = b as Account;
    const n = a as Account;
    const what = diffs([
      ['name', o.name, n.name],
      ['closed', yesNo(o.closed), yesNo(n.closed)],
      ['note', o.note || 'none', n.note || 'none'],
    ]);
    return `Changed account ${o.name}: ${what || 'details updated'}`;
  });
}

const yesNo = (v: boolean) => (v ? 'yes' : 'no');

function describeTarget(t: Target | undefined): string {
  if (!t) return 'none';
  const amt = formatMoney(t.amount);
  if (t.type === 'monthly') return `${amt} each month (${t.mode === 'refill' ? 'refill' : 'set aside'})`;
  if (t.type === 'balance') return `save ${amt}`;
  const repeat = t.repeat ? `, every ${t.repeat.every} ${t.repeat.unit}(s)` : '';
  return `${amt} by ${t.date ? formatDate(t.date) : formatMonth(t.month)}${repeat}`;
}
