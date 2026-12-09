// Card L29 (port 2.16c, R4-8A fix 3, C14, 39 F2A, CC12, PK11 A): the bytes of a model download as they arrive. The display
// answer is counted as it is read when it carries its length (Content-Length, and no Content-Encoding: a compressed
// answer's length is not the length the page reads). PK11 A: shown whenever the length is known, no threshold.

// The answer's own length, or null when it is not known.
export function answerLength(response) {
  const headers = response?.headers;
  if (!headers || typeof headers.get !== 'function') return null;
  const encoding = (headers.get('content-encoding') || '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') return null;
  const length = Number(headers.get('content-length'));
  return Number.isFinite(length) && length > 0 ? length : null;
}

// The same answer, read through a counter: `onBytes(loaded, total)` after each chunk. An answer with no body or no known
// length is handed back as it is.
export function countedResponse(response, onBytes) {
  const total = answerLength(response);
  if (!total || !response.body || typeof response.body.getReader !== 'function' || typeof Response !== 'function') return response;
  let loaded = 0;
  const reader = response.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      const {done, value} = await reader.read();
      if (done) { controller.close(); return; }
      loaded += value.byteLength;
      try { onBytes(loaded, total); } catch (error) { (globalThis.reportError || console.error)(error); }
      controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
  onBytes(0, total);
  return new Response(body, {status: response.status, statusText: response.statusText, headers: response.headers});
}
