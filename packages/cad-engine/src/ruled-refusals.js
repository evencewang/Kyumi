// Card 2.35 (DECISIONS, 6.2 question A; rung 1 M3B, PK3 A): a host's measuring refusal that M3B or PK3 names is drawn
// plainly in its ruled colour, not as red "Could not inspect selection: {words}". Keyed on the answer's reason, else on
// the ruled words themselves (the API's breaker and the app's lost access carry no reason of their own; see
// port/build/6.2/REPORT.md; 2.42 adds W13 to W15 by round 59.6). The lab's own server sends none of these, so the lab
// page is unchanged (CC85).

// Evence's words, red (W11, approved as drawn, 59.8): the API's slow-query refusal, reason 'too-complex'.
export const TOO_COMPLEX_LINE = 'The selected geometry is too complex to measure in time.';
// Evence's words, yellow (W12, approved as drawn, 59.8): the API's breaker is open for that part.
export const NOT_NOW_LINE = 'This geometry cannot be measured right now.';
// 39 M3B (Evence's words): the person can no longer read the file version. Card 5.12a (58.10 A, D11's table): a refusal, so
// yellow (2.35 built it red).
export const NO_ACCESS_LINE = 'You no longer have access to this file.';
// Card 2.42 (59.6 A, W13): the sign-in lapsed and could not be refreshed (the app's service answers 401 'unauthenticated'
// with "Authentication is required."). Red, the failure kind, with no "Could not inspect selection:" before it.
export const SIGN_IN_LINE = 'Sign in again to measure.';
export const SIGNED_OUT_WORDS = 'Authentication is required.';
// Card 2.42 (59.6 A, W14): the model was reconverted while open (the API's 409 cad_bundle_stale, reason superseded).
// Red, the API's own words with no prefix.
export const MODEL_CHANGED_LINE = 'The model changed since it was loaded. Reload it to measure.';
// Card 2.42 (59.6 A, W15): no file version known for the model yet (the app's service, code 'not_ready', and the API's
// 409 not_ready). Yellow like W12, with no prefix.
export const NO_MODEL_LINE = 'Measuring is not available for this model right now.';

// {text, kind} for a ruled refusal, else null (the lab's own line then).
export function ruledRefusal(error) {
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  if (error?.reason === 'too-complex' || message === TOO_COMPLEX_LINE) return {text: TOO_COMPLEX_LINE, kind: 'error'};
  if (message === NOT_NOW_LINE) return {text: NOT_NOW_LINE, kind: 'warning'};
  if (message === NO_ACCESS_LINE) return {text: NO_ACCESS_LINE, kind: 'warning'};
  if (error?.code === 'unauthenticated' || error?.status === 401 || message === SIGNED_OUT_WORDS || message === SIGN_IN_LINE) return {text: SIGN_IN_LINE, kind: 'error'};
  if (message === MODEL_CHANGED_LINE) return {text: MODEL_CHANGED_LINE, kind: 'error'};
  if (message === NO_MODEL_LINE) return {text: NO_MODEL_LINE, kind: 'warning'};
  return null;
}

// Card 5.12a (58.10 A, 39 M3B): a host's own words shown alone on the lab's line (a refused Remove pin, card 2.42's W2
// path) take their ruled kind: "You no longer have access to this file." is a refusal (yellow) wherever the lab draws it;
// any other words are a failure (red, 59.7 A).
export const hostWordsKind = words => (typeof words === 'string' && words.trim() === NO_ACCESS_LINE ? 'warning' : 'error');
