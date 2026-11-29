import { useState, useSyncExternalStore } from 'react';
import { Modal } from './common';

/**
 * The app's own "type a name" pop-up. Use this, not window.prompt(), which some browsers
 * (including app-embedded ones) don't support.
 */
interface Question {
  title: string;
  label: string;
  initial?: string;
  submitLabel: string;
  /** Why the text can't be used, or null if it can. Shown in the pop-up. */
  validate?: (text: string) => string | null;
}

let pending: (Question & { id: number; resolve: (text: string | null) => void }) | null = null;
let nextId = 0;
const listeners = new Set<() => void>();

function setPending(next: typeof pending) {
  pending = next;
  listeners.forEach((l) => l());
}

/** Resolves to the trimmed text, or null if cancelled. */
export function askText(question: Question): Promise<string | null> {
  pending?.resolve(null);
  return new Promise((resolve) => setPending({ ...question, id: ++nextId, resolve }));
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Shows the pop-up for askText. Render once, near the top of the app. */
export function AskTextHost() {
  const question = useSyncExternalStore(subscribe, () => pending);
  return question && <AskTextModal key={question.id} question={question} />;
}

function AskTextModal({ question }: { question: NonNullable<typeof pending> }) {
  const [text, setText] = useState(question.initial ?? '');
  const [error, setError] = useState('');

  const finish = (value: string | null) => {
    setPending(null);
    question.resolve(value);
  };
  const submit = () => {
    const value = text.trim();
    const problem = value ? (question.validate?.(value) ?? null) : 'Enter a name.';
    if (problem) setError(problem);
    else finish(value);
  };

  return (
    <Modal title={question.title} onClose={() => finish(null)}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label>
          {question.label}
          <input autoFocus autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} onFocus={(e) => e.target.select()} />
        </label>
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="row">
          <span className="spacer" />
          <button type="button" className="btn" onClick={() => finish(null)}>
            Cancel
          </button>
          <button type="submit" className="btn primary">
            {question.submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
