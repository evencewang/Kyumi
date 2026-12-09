// Card L23 (port 2.12; E1A, C9, design D6 "Client side" and D11): Measure against a busy server. The measuring service
// Measure asks (D2 `geometry.measure`) wrapped so that:
//   - a 429, 503 or 504 answer, or a failed fetch, is asked again quietly (the card keeps "Reading original CAD
//     geometry…"), after the answer's Retry-After or MEASURE_QUIET_WAIT_MS, at most MEASURE_QUIET_RETRIES times;
//   - after that the answer is the lab's "unavailable" tier: `{ok: false, code: 'busy', status, error, retryAfterMs}`
//     with D11's words for the status (a failed fetch keeps the lab's own words), which Measure shows on the lab's line
//     with Retry, held for Retry-After (measurement.js offerRetry);
//   - a request whose signal is aborted (its picks changed) stops at once, in its wait or its fetch (stale requests are
//     cancelled);
//   - an answer is remembered by its request, so the same request is answered without asking again (a repeated pair; a
//     units change never asks at all, measurement.js formats the answer it has).
// The quiet retries, their wait and the memory's size follow Evence's kept behaviour (port-review/06, his
// measure-failures.ts: three quiet retries, 2 s when the answer names no wait). No DOM; the timers are injected.

export const MEASURE_QUIET_RETRIES = 3;
export const MEASURE_QUIET_WAIT_MS = 2000;
// A Retry-After longer than this is not waited out quietly: the line says so at once, and Retry counts it down.
export const MEASURE_QUIET_MAX_MS = 10000;
export const MEASURE_MEMORY = 64;
// CC85: the cut surface profiles are not remembered (their answers can be large, the Drone's cut; each hit is a clone);
// the cap picking keeps its own profiles.
export const UNREMEMBERED_OPERATIONS = Object.freeze(['section_profile_v1']);
export const BUSY_STATUSES = Object.freeze([429, 503, 504]);
// D11 (39 M3B, Evence's words, verbatim) and their colours (MX3b: a refusal soft yellow, a failure soft red).
export const BUSY_WORDS = Object.freeze({
  429: Object.freeze({text: 'Too many measurements at once. Try again in a moment.', kind: 'warning'}),
  503: Object.freeze({text: 'The measurement service is busy.', kind: 'warning'}),
  504: Object.freeze({text: 'Measuring took too long.', kind: 'error'}),
});

// Retry-After in milliseconds: delay seconds or an HTTP date; null when absent or unreadable.
export function retryAfterMs(value, now = Date.now()) {
  if (value == null || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : null;
  const text = String(value).trim();
  if (/^\d+(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  const at = Date.parse(text);
  return Number.isFinite(at) ? Math.max(0, at - now) : null;
}

const aborted = (signal, error) => Boolean(signal?.aborted) || error?.name === 'AbortError';
const abortError = () => Object.assign(new Error('The request was cancelled.'), {name: 'AbortError', code: 'aborted'});

// What a failed attempt was, or null (an answer, or a refusal of the picks themselves): {status, retryAfterMs, error}.
export function busyFailure({answer = null, error = null, now = Date.now()} = {}) {
  if (error) return {status: 'network', retryAfterMs: null, error};
  if (answer && answer.ok === false && BUSY_STATUSES.includes(answer.status)) return {status: answer.status, retryAfterMs: retryAfterMs(answer.retryAfter, now)};
  return null;
}

// The answer of the "unavailable" tier after the quiet retries. A failed fetch keeps the lab's own words (its error's
// message, which Measure shows as "Could not inspect selection: …", in red).
export function busyAnswer(failure) {
  const words = BUSY_WORDS[failure.status];
  return {ok: false, code: 'busy', status: failure.status, retryAfterMs: failure.retryAfterMs ?? null,
    error: words ? words.text : (failure.error?.message || 'Failed to fetch'), kind: words ? words.kind : 'error'};
}

// Retry's label while it is held (its seconds count down) and when it may run.
// PK22 A (47.3): "Retry in N s" while held, then "Retry".
export const retryLabel = waitMs => (waitMs > 0 ? `Retry in ${Math.ceil(waitMs / 1000)} s` : 'Retry');

// `robust` on the returned service (and on a host's own, D2 remark): it already does this, so it is used as it is.
// `quiet` (CC85): the quiet retries and the busy tier are for a host's measuring service; the lab page's own service
// (quiet false) answers as at the freeze, a failure at once in the lab's words, with cancelling and memory kept.
export function createMeasureService(service, {setTimer = setTimeout, clearTimer = clearTimeout, now = () => Date.now(), quiet = true,
  retries = MEASURE_QUIET_RETRIES, waitMs = MEASURE_QUIET_WAIT_MS, maxQuietMs = MEASURE_QUIET_MAX_MS, memory = MEASURE_MEMORY} = {}) {
  if (service?.robust) return service;
  const answers = new Map();
  const remember = (key, answer) => {
    answers.delete(key);
    answers.set(key, structuredClone(answer));
    while (answers.size > memory) answers.delete(answers.keys().next().value);
  };
  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(abortError()); return; }
    const onAbort = () => { clearTimer(id); reject(abortError()); };
    const id = setTimer(() => { signal?.removeEventListener?.('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener?.('abort', onAbort, {once: true});
  });
  async function measure(body, options = {}) {
    const {signal} = options;
    const key = UNREMEMBERED_OPERATIONS.includes(body?.operation) ? null : JSON.stringify(body);
    if (key !== null && answers.has(key)) { const answer = answers.get(key); answers.delete(key); answers.set(key, answer); return structuredClone(answer); }
    for (let attempt = 0; ; attempt += 1) {
      if (signal?.aborted) throw abortError();
      let answer = null, failure = null;
      try {
        answer = await service.measure(body, options);
        failure = busyFailure({answer, now: now()});
      } catch (error) {
        if (aborted(signal, error)) throw error?.name === 'AbortError' ? error : abortError();
        if (!quiet) throw error; // CC85: the lab page's service, as at the freeze
        failure = busyFailure({error});
      }
      if (!failure || !quiet) {
        if (answer?.ok !== false && key !== null) remember(key, answer);
        return answer;
      }
      const wait = failure.retryAfterMs ?? waitMs;
      if (attempt >= retries || wait > maxQuietMs) return busyAnswer(failure);
      await sleep(wait, signal);
    }
  }
  return {
    robust: true,
    health: (...args) => service.health(...args),
    measure,
    // For checks: how many answers are remembered.
    get remembered() { return answers.size; },
  };
}
