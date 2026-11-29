import { createBudget, nameProblem, switchBudget, useBudgets } from '../budgets';
import { askText } from './AskText';

const NEW = '__new__';

/** Ask for a name, make the budget and open it. */
export async function newBudget() {
  const name = await askText({ title: 'New budget', label: 'Name', submitLabel: 'Create budget', validate: (n) => nameProblem(n) });
  if (name !== null) switchBudget(createBudget(name).id);
}

/** The sidebar's budget picker. */
export function BudgetSwitcher() {
  const { budgets, open } = useBudgets();
  return (
    <select
      className="budget-switcher"
      aria-label="Budget"
      value={open.id}
      onChange={(e) => (e.target.value === NEW ? newBudget() : switchBudget(e.target.value))}
    >
      {budgets.map((b) => (
        <option key={b.id} value={b.id}>
          {b.name}
        </option>
      ))}
      <option value={NEW}>+ New budget…</option>
    </select>
  );
}
