export const INSPECTION_HISTORY_LIMIT = 50;

const copy = value => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function createInspectionState(initial, limit = INSPECTION_HISTORY_LIMIT) {
  let state = copy(initial);
  let undoStack = [];
  let redoStack = [];
  let transaction = null;
  let lastTransitionKind = 'edit';
  let restoringDepth = 0;
  // Card 2.10b: each step has an id, so a step the host refused on its undo or redo can be dropped.
  let nextCommandId = 1;
  let lastCommandId = null;
  const publish = () => copy(state);
  const push = (before, after, kind = 'edit') => {
    if (same(before, after)) return false;
    undoStack = [...undoStack, {id: nextCommandId++, before: copy(before), after: copy(after), kind}].slice(-limit);
    redoStack = [];
    return true;
  };
  return {
    get value() { return publish(); },
    get canUndo() { return undoStack.length > 0; },
    get canRedo() { return redoStack.length > 0; },
    get undoCount() { return undoStack.length; },
    get redoCount() { return redoStack.length; },
    change(next, kind = 'edit') {
      const after = copy(typeof next === 'function' ? next(publish()) : next);
      if (same(state, after)) return false;
      const before = state;
      state = after;
      if (!transaction) push(before, after, kind);
      return true;
    },
    begin() { if (!transaction) transaction = publish(); },
    finish() {
      if (!transaction) return false;
      const before = transaction;
      transaction = null;
      return push(before, state);
    },
    cancel() {
      if (!transaction) return false;
      state = transaction;
      transaction = null;
      return true;
    },
    undo() {
      if (!undoStack.length) return null;
      if (transaction) this.finish();
      const command = undoStack.at(-1);
      lastTransitionKind = command.kind;
      lastCommandId = command.id;
      undoStack = undoStack.slice(0, -1);
      redoStack = [...redoStack, command];
      state = copy(command.before);
      return publish();
    },
    redo() {
      if (!redoStack.length) return null;
      const command = redoStack.at(-1);
      lastTransitionKind = command.kind;
      lastCommandId = command.id;
      redoStack = redoStack.slice(0, -1);
      undoStack = [...undoStack, command];
      state = copy(command.after);
      return publish();
    },
    newModel(next) {
      state = copy(next);
      undoStack = [];
      redoStack = [];
      transaction = null;
      return publish();
    },
    replace(next) { state = copy(next); return publish(); },
    // Map every state this history holds (the current one, an open transaction's start, each step's before and after)
    // through `fn`: a change from outside (another tab's GT1 items) becomes part of every step, so an Undo or a cancelled
    // gesture here never takes it back (AN1-GT1 review2, Minor 6).
    // Card 2.10 fix round: `fn` gets the step a snapshot belongs to as its second argument (null for the current state and
    // an open transaction's start), so a rebase can leave a step's own change in place.
    rebase(fn) {
      state = copy(fn(copy(state), null));
      if (transaction) transaction = copy(fn(copy(transaction), null));
      const map = command => ({...command, before: copy(fn(copy(command.before), command)), after: copy(fn(copy(command.after), command))});
      undoStack = undoStack.map(map);
      redoStack = redoStack.map(map);
      return publish();
    },
    get inTransaction() { return Boolean(transaction); },
    // True only while an open transaction has actually changed something (an unmoved slider click has not).
    get dirty() { return Boolean(transaction) && !same(transaction, state); },
    get lastTransitionKind() { return lastTransitionKind; },
    // Card 2.10b (18.3A, R2-7A): the step the last undo or redo walked, and dropping it from both stacks (someone else
    // changed the thing since: the step can no longer be taken back or done again). True when it was there.
    get lastCommandId() { return lastCommandId; },
    // Card 2.10 fix round: the id of the newest step on the Undo stack (a step just recorded), or null.
    get newestId() { return undoStack.at(-1)?.id ?? null; },
    drop(id) {
      const before = undoStack.length + redoStack.length;
      undoStack = undoStack.filter(command => command.id !== id);
      redoStack = redoStack.filter(command => command.id !== id);
      return undoStack.length + redoStack.length !== before;
    },
    // A restore writes the lab's controls back; the changes that fires are not new steps. `whileRestoring(fn)` holds that
    // state for `fn` and always lets it go, even when `fn` throws (main.js sweep, Minor 15: a throw left recording off for
    // the rest of the session).
    whileRestoring(fn) {
      restoringDepth += 1;
      try { return fn(); } finally { restoringDepth -= 1; }
    },
    get restoring() { return restoringDepth > 0; },
  };
}
