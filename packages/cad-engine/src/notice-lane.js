// The one notice line, four tiers (card B1; BEHAVIOUR 8b; DECISIONS "Turn 3 review /align" round 2, item 4). What the
// line shows is decided here, from what the lab reports; main.js only writes the text when it changes.
//   1. question  The discard question (Discard this pin draft?) stays until it is answered.
//   2. message   A one-off message (a refusal, "Pick again", "Section restored for this pin", "Measurement cleared")
//                takes the line for about 4 s, then gives it back. A newer message replaces it and restarts the time.
//   3. tool      The armed tool's instruction (placing, the Measure step, the Section face pick, Move spot). Its
//                second part is the snap name while a snap mark shows, else a short hint.
//   4. state     Ongoing states ("N pins hidden by the cut", "See-through on", "See inside: other parts are
//                see-through"), only while no tool is armed; with none of them, the resting line (the model on screen).
// A file loading, and a failed load kept until the next action, are ongoing states that rank above the tool line
// (`busy`, card B1 correction round): the lab shows no other sign of a load.
// No DOM here: the clock and timers are injected, so the tests drive time by hand.

export const NOTICE_TIERS = Object.freeze(['question', 'message', 'tool', 'state']);
export const MESSAGE_MS = 4000;
// Card MX3b (DECISIONS "MX3 group 8 APPROVED", O4): a message carries its kind. Only Measure passes one: 'warning' (a
// refusal or another Measure notice, soft yellow) or 'error' (a failure, soft red); every other message is 'message'
// (the white one). The two coloured kinds fade for their last FADE_MS (review E4); the time on the line is MESSAGE_MS
// for every kind.
export const MESSAGE_KINDS = Object.freeze(['message', 'warning', 'error']);
export const FADING_KINDS = Object.freeze(['warning', 'error']);
export const FADE_MS = 150;
export const messageKind = kind => MESSAGE_KINDS.includes(kind) ? kind : 'message';

const clean = value => typeof value === 'string' ? value.trim() : '';

// The tool line: its instruction, then the snap name (or, with no snap, the hint) as its second part.
// {text: 'Pick B', snap: 'Midpoint, Edge 12, Bracket'} → 'Pick B. Midpoint, Edge 12, Bracket'.
export function toolLineText(tool) {
  const text = clean(tool?.text);
  if (!text) return '';
  const second = clean(tool.snap) || clean(tool.hint);
  return second ? `${text.replace(/[.\s]+$/, '')}. ${second}` : text;
}

// Several ongoing states share the line, in the order given.
export const stateLineText = (states = []) => (Array.isArray(states) ? states : []).map(clean).filter(Boolean).join(' ');

// Pure: which tier shows, and its text. `message` is the live message's text (null once it has run out) and
// `messageKind` its kind (card MX3b): the message tier carries it as `kind`; the other tiers have none. `busy` is a load
// in progress or a failed load, an ongoing state shown above the tool line.
export function resolveNotice({question = null, message = null, messageKind: kind = 'message', busy = null, tool = null, states = [], rest = ''} = {}) {
  if (clean(question)) return {tier: 'question', text: clean(question)};
  if (clean(message)) return {tier: 'message', text: clean(message), kind: messageKind(kind)};
  if (clean(busy)) return {tier: 'state', text: clean(busy)};
  const toolText = toolLineText(tool);
  if (toolText) return {tier: 'tool', text: toolText};
  const stateText = stateLineText(states);
  return {tier: 'state', text: stateText || clean(rest)};
}

// ---------------------------------------------------------------------------------------------------------------
// Tool lines (tier 3). Each returns {text, hint} or null; the snap name, when one shows, replaces the hint.
// ---------------------------------------------------------------------------------------------------------------

const FRAME_STEPS = Object.freeze({
  origin: {text: 'Pick the frame origin', hint: 'A vertex'},
  normal: {text: 'Pick the frame normal', hint: 'A planar face'},
  xDirection: {text: 'Pick the frame X direction', hint: 'An edge'},
});

// Measure's step, in the canvas's words (3E: Pick A, Pick B, A to B measured). A frame pick or a total's pick is the
// step while it is armed.
// TX1 review m4 and review 2 m6: what a dead command says when pressed: its reason, else its title, else nothing (a
// reasonless dead command is silent; gap 31).
export const deadNotice = button => button?.dataset?.reason || button?.title || '';

export function measureStepLine({slots = [null, null], pairFinished = false, armedSlot = null, framePickSlot = null, framePickPoints = false,
  aggregatePickKind = null, pointPicks = false} = {}) {
  if (framePickSlot && FRAME_STEPS[framePickSlot]) {
    const step = FRAME_STEPS[framePickSlot];
    return framePickSlot === 'origin' && framePickPoints ? {text: step.text, hint: 'A vertex, edge end, circle centre or midpoint'} : {...step};
  }
  if (aggregatePickKind === 'face') return {text: 'Pick faces for the total area', hint: 'Each click adds one'};
  if (aggregatePickKind === 'edge') return {text: 'Pick edges for the total length', hint: 'Each click adds one'};
  const kinds = pointPicks ? 'Point to point' : 'A vertex, edge or face';
  if (armedSlot === 'A' || armedSlot === 'B') return {text: `Pick ${armedSlot}`, hint: kinds};
  const [a, b] = Array.isArray(slots) ? slots : [null, null];
  // With A and B set, the next plain click starts a new pair (F1 ruling "A then B"); so does any click once Measure was
  // closed and opened again on a finished pick (pairFinished).
  // Card TX1: no hint; the next click starts a new A (the Measure pick flow ruling).
  if (a && b) return {text: 'A to B measured', hint: ''};
  if (a && pairFinished) return {text: 'Pick a new A', hint: kinds};
  if (a) return {text: 'Pick B', hint: kinds};
  return {text: 'Pick A', hint: kinds};
}

// Comment's line: placing, a draft waiting for its title, kind and severity (cards L1 and U4: nothing is preselected;
// each part drops as it is chosen; card S1: in the form's order, title, Kind, Severity), or Move spot.
// Card 2.65 (5.21 S6, CC175): `submitWord` is the word on the button the person sees: the lab form's Save, or the host's
// own (options.pinSubmitWord, the app's "Publish").
export const DRAFT_SUBMIT_WORD = 'Save';
export function draftSubmitWord(word) {
  const text = typeof word === 'string' ? word.trim() : '';
  return text || DRAFT_SUBMIT_WORD;
}
export function draftStepText({severity = null, kind = null, titled = false, submitWord = DRAFT_SUBMIT_WORD} = {}) {
  const save = draftSubmitWord(submitWord);
  const pick = [!kind && 'kind', !severity && 'severity'].filter(Boolean);
  const parts = [titled ? '' : 'add a title', pick.length ? `pick a ${pick.join(' and ')}` : ''].filter(Boolean);
  // One step left reads "… and Save"; more than one, "…, then Save" (S1 review 11: the same rule every time).
  const left = (titled ? 0 : 1) + pick.length;
  const text = parts.length ? `${parts.join(', ')}${left > 1 ? ', then' : ' and'} ${save}` : save;
  return text[0].toUpperCase() + text.slice(1);
}
export function commentToolLine({armed = false, draftTarget = null, draftSeverity = null, draftKind = null, draftTitled = false, draftSubmitWord: submitWord = DRAFT_SUBMIT_WORD,
  movingTitle = null} = {}) {
  if (typeof movingTitle === 'string') return {text: `Move spot: click the new spot for ${movingTitle}`, hint: 'Escape cancels'};
  if (!armed) return null;
  // The draft's line keeps its whole step for #status; the drawn toast shows it as "New issue" (card P1, 1O-c). `draft`
  // and `severity` tell the toast so.
  if (draftTarget) return {text: `Draft pin on ${draftTarget}. ${draftStepText({severity: draftSeverity, kind: draftKind, titled: draftTitled, submitWord})}`,
    hint: 'Click the model again to move it', draft: true, severity: draftSeverity || null};
  // The tool's name is Place Pin (card P1, 1K-a); the code keeps "comment".
  return {text: 'Click the model to place a pin', hint: 'Escape turns Place Pin off'};
}

export const SECTION_PICK_LINE = Object.freeze({text: 'Pick an original planar face for the section plane', hint: 'Escape cancels'});

// The line over time. `read()` returns {question, tool, states, rest} as they are now; `write({tier, text, kind})` is
// called only when what shows changes, so a live region never hears the same text again because a frame was drawn.
// Card MX3b: `leave(on)` says when a coloured message starts to fade (true, `fadeMs` before its time runs out) and when
// the fade no longer applies (false: a newer message, its end, or a dismiss). It never delays the line: the message still
// gives the line back at `messageMs`, when #status changes as before (review D3).
export function createNoticeLane({read = () => ({}), write = () => {}, now = () => Date.now(), setTimer = setTimeout,
  clearTimer = clearTimeout, messageMs = MESSAGE_MS, fadeMs = FADE_MS, leave = () => {}} = {}) {
  let message = null;
  let timer = null;
  let fadeTimer = null;
  let leaving = false;
  let shown = {tier: null, text: null};
  // W7FIX3 review M1: while the drawn notice waits undrawn (the open Measure menu left it no room), the message's time
  // stands still: no expiry, no fade. Released, it shows for a whole `messageMs` (never lost, never a flash).
  let holding = false;

  function setLeaving(on) {
    if (fadeTimer !== null && !on) { clearTimer(fadeTimer); fadeTimer = null; }
    if (leaving === on) return;
    leaving = on;
    leave(on);
  }

  function sync() {
    if (message && now() >= message.until) { message = null; setLeaving(false); }
    const next = resolveNotice({...(read() || {}), message: message?.text || null, messageKind: message?.kind});
    if (next.tier !== shown.tier || next.text !== shown.text || next.kind !== shown.kind) {
      shown = next;
      write({...next});
    }
    return {...shown};
  }

  // A one-off message: it takes the line now (under a question) and gives it back after `messageMs`. `kind` (card MX3b):
  // 'warning' or 'error' for Measure's coloured notices; anything else is the white message. A newer message replaces
  // the older one and restarts the time, whatever their kinds.
  // Review m7: any `options` is safe (undefined, null, no kind): it is the white message then.
  function stopTimers() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    setLeaving(false);
  }
  // Start `posted`'s time: a whole `messageMs` from now (standing still while held).
  function run(posted) {
    stopTimers();
    if (holding) { posted.until = Infinity; return; }
    posted.until = now() + messageMs;
    // The timer owns this message: whatever the clock says when it fires, this message has run out.
    timer = setTimer(() => { timer = null; if (message === posted) { message = null; setLeaving(false); } sync(); }, messageMs);
    if (FADING_KINDS.includes(posted.kind) && fadeMs > 0 && fadeMs < messageMs) {
      fadeTimer = setTimer(() => { fadeTimer = null; if (message === posted) setLeaving(true); }, messageMs - fadeMs);
    }
  }
  function post(text, options) {
    const value = clean(text);
    if (!value) return sync();
    const posted = {text: value, kind: messageKind(options?.kind), at: now(), until: now() + messageMs};
    message = posted;
    run(posted);
    return sync();
  }
  // W7FIX3 review M1: hold (true) while the drawn notice waits; release (false) when it can show again.
  function hold(on) {
    const next = Boolean(on);
    if (next === holding) return {...shown};
    holding = next;
    if (message) run(message);
    return sync();
  }

  // Arming or switching a tool ends the current message at once (card B1 correction round), so its line shows. A
  // coloured message ends the same way (card MX3b).
  function dismissMessage() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    message = null;
    setLeaving(false);
    return sync();
  }

  return {
    post,
    sync,
    dismissMessage,
    hold,
    get holding() { return holding; },
    get current() { return {...shown}; },
    get message() { return message ? {...message} : null; },
    // Card MX3b, for checks: whether the coloured message is fading now.
    get leaving() { return leaving; },
  };
}
