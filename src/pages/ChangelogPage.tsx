import { useLiveQuery } from 'dexie-react-hooks';
import { useState } from 'react';
import { db } from '../db';
import type { HistoryEntry } from '../history';

const PAGE_SIZE = 100;
/** Longer entries (imports, restores) start collapsed to this many lines. */
const PREVIEW_LINES = 5;

const BADGES: Partial<Record<HistoryEntry['state'], [label: string, title: string]>> = {
  undone: ['Undone', 'You can bring this back with Redo'],
  dropped: ['Undone', "A newer change was made, so this can't be redone"],
  synced: ['From sync', "Made on another device, so it can't be undone here"],
  stale: ['Can’t undo or redo', 'The records were changed since'],
};

export function ChangelogPage() {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const result = useLiveQuery(async () => {
    const [entries, total] = await Promise.all([db.history.reverse().limit(limit).toArray(), db.history.count()]);
    return { entries, total };
  }, [limit]);

  if (!result) return null;
  const { entries, total } = result;
  const day = (at: number) => new Date(at).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  return (
    <div className="page">
      <div className="page-header">
        <h1>Changelog</h1>
      </div>
      <div className="stack changelog">
        <p className="muted" style={{ margin: 0 }}>
          Every change to your budget, newest first. Undo reverses the most recent change that's still in effect. This history is kept on this device only and isn't
          included in backups.
        </p>
        {total === 0 && <div className="card muted">No changes yet. Changes you make from now on will be listed here.</div>}
        {entries.map((e, i) => (
          <div key={e.seq} className="stack">
            {(i === 0 || day(e.at) !== day(entries[i - 1].at)) && <h3>{day(e.at)}</h3>}
            <Entry entry={e} />
          </div>
        ))}
        {total > entries.length && (
          <div>
            <button className="btn" onClick={() => setLimit(limit + PAGE_SIZE)}>
              Show older changes ({total - entries.length} more)
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Entry({ entry }: { entry: HistoryEntry }) {
  const [open, setOpen] = useState(false);
  const badge = BADGES[entry.state];
  const lines = open ? entry.details : entry.details.slice(0, PREVIEW_LINES);
  const undone = entry.state === 'undone' || entry.state === 'dropped';
  return (
    <div className={`card change${undone ? ' undone' : ''}`}>
      <div className="row">
        <strong>{entry.label}</strong>
        {badge && (
          <span className="tag" title={badge[1]}>
            {badge[0]}
          </span>
        )}
        <span className="spacer" />
        <time className="muted" dateTime={new Date(entry.at).toISOString()}>
          {new Date(entry.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
        </time>
      </div>
      <ul>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {entry.details.length > PREVIEW_LINES && (
        <button className="link-btn" onClick={() => setOpen(!open)}>
          {open ? 'Show less' : `Show all ${entry.details.length}`}
        </button>
      )}
    </div>
  );
}
