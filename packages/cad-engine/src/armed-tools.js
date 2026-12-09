// What an action ends before it takes over (main.js sweep, Minor 14): the other tools it turns off run inside the run the
// draft question calls, never before it, so Keep editing leaves everything as it was (an open GT1 bar, an Annotate
// session) and Discard ends them and goes ahead. `ends()` turns the other tools off and may return a function to run after
// the action (a line to say once the new tool has armed); `run(value)` is the action.
export function endsThenRuns(ends, run) {
  return value => {
    const after = ends?.();
    const result = run(value);
    if (typeof after === 'function') after();
    return result;
  };
}

// The one list of what can own the left button (main.js sweep, Minor 13): Measure, Place Pin, a spot move, a Section face
// pick, Annotate and GD&T placing. `tools` is main.js's armedTools() reading ({measure, place, move, sectionPick,
// annotate, gdt}); `except` names the asker (GD&T asks whether another tool is armed, and so does Annotate).
export const ARMED_TOOLS = Object.freeze(['measure', 'place', 'move', 'sectionPick', 'annotate', 'gdt']);
export const anyArmed = (tools = {}, {except = []} = {}) => ARMED_TOOLS.some(key => !except.includes(key) && Boolean(tools[key]));
// Annotate's word for the tool that ends it: 'measure', 'place' (Place Pin or a spot move) or 'section' (a face pick).
export function otherToolFor(tools = {}) {
  if (tools.measure) return 'measure';
  if (tools.place || tools.move) return 'place';
  if (tools.sectionPick) return 'section';
  return null;
}
