import Dexie from 'dexie';
import { useState } from 'react';
import { createBudget, dbName, listBudgets, nameProblem, removeFromList, renameBudget, switchBudget, uniqueName, useBudgets, type BudgetInfo } from '../budgets';
import { GOOGLE_CLIENT_ID } from '../config';
import * as drive from '../sync/drive';
import { askText } from './AskText';
import { newBudget } from './BudgetSwitcher';
import { Modal } from './common';

/** Settings card: open, rename, add and delete budgets. */
export function BudgetsCard() {
  const { budgets, open: current } = useBudgets();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /** Budgets found in Google Drive that aren't on this device; null = pop-up closed. */
  const [found, setFound] = useState<drive.DriveBudget[] | null>(null);

  const run = async (fn: () => unknown) => {
    setError('');
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const rename = (b: BudgetInfo) =>
    run(async () => {
      const name = await askText({ title: 'Rename budget', label: 'Name', initial: b.name, submitLabel: 'Rename', validate: (n) => nameProblem(n, b.id) });
      if (name !== null) renameBudget(b.id, name);
    });

  const remove = (b: BudgetInfo) =>
    run(async () => {
      if (
        !confirm(
          `Permanently delete the budget "${b.name}" from this device, including its changelog? This can't be undone, so download a backup first if you might want it. A copy synced to Google Drive isn't deleted.`,
        )
      )
        return;
      await Dexie.delete(dbName(b.id));
      removeFromList(b.id);
    });

  const findInDrive = async () => {
    setBusy(true);
    await run(async () => {
      const token = (await drive.getToken()) ?? (await drive.signIn());
      const here = new Set(listBudgets().map((b) => b.id));
      setFound((await drive.listBudgetFiles(token)).filter((b) => !here.has(b.id)));
    });
    setBusy(false);
  };

  return (
    <div className="card stack">
      <h2>Budgets</h2>
      <p className="muted" style={{ margin: 0 }}>
        Each budget has its own accounts, categories, changelog, backups and sync. The rest of this page applies to the open budget, <strong>{current.name}</strong>.
      </p>
      <ul className="budget-list">
        {budgets.map((b) => (
          <li key={b.id} className="row">
            <span className="name">{b.name}</span>
            {b.id === current.id && <span className="tag">Open</span>}
            <span className="spacer" />
            {b.id !== current.id && (
              <button className="btn small" onClick={() => switchBudget(b.id)}>
                Open
              </button>
            )}
            <button className="btn small" onClick={() => rename(b)}>
              Rename
            </button>
            {b.id !== current.id && (
              <button className="btn small danger" onClick={() => remove(b)}>
                Delete
              </button>
            )}
          </li>
        ))}
      </ul>
      <div className="row">
        <button className="btn" onClick={newBudget}>
          + New budget
        </button>
        {GOOGLE_CLIENT_ID && (
          <button className="btn" disabled={busy} onClick={findInDrive} onPointerEnter={() => drive.preloadGoogle().catch(() => {})}>
            {busy ? 'Looking…' : 'Add a budget from Google Drive'}
          </button>
        )}
      </div>
      {budgets.length > 1 && (
        <div className="muted" style={{ fontSize: 13 }}>
          To delete the open budget, open a different one first.
        </div>
      )}
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {found && (
        <Modal title="Add a budget from Google Drive" onClose={() => setFound(null)}>
          {found.length === 0 ? (
            <p style={{ margin: 0 }}>No other synced budgets were found. Every budget in Google Drive is already on this device, or sync hasn't been turned on for it.</p>
          ) : (
            <>
              <p style={{ margin: 0 }}>
                Pick a budget. It opens in Settings, where you choose <strong>Connect Google Drive</strong> and enter that budget's passphrase.
              </p>
              {found.map((b) => (
                <button key={b.id} className="btn" onClick={() => run(() => switchBudget(createBudget(uniqueName(b.name), b.id).id, '/settings'))}>
                  {b.name} (last changed {new Date(b.modified).toLocaleDateString()})
                </button>
              ))}
            </>
          )}
        </Modal>
      )}
    </div>
  );
}
