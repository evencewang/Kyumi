// Card L3 (port 2.3, 25.9A read by R2-4A, 05-mount-3 R4, design D2 "Disposal"): one viewer's lifetime. Everything the
// viewer hangs on the page (window, document and media query listeners, observers, animation frames, timers) is
// registered through here, so dispose() takes it all down in one go: one AbortController signal for every listener,
// the observers disconnected, the frames and timers cancelled. After dispose() nothing new is registered and a callback
// already queued does nothing.
//
// createViewer (main.js) shadows the page globals with these (`window`, `globalThis`, the bare `addEventListener`,
// `ResizeObserver`, `MutationObserver`, `requestAnimationFrame`, `setTimeout`, ...), so the lab's lines read as they did.
export function createLifecycle(win = globalThis) {
  const controller = new AbortController();
  const {signal} = controller;
  const observers = new Set();
  const frames = new Set();
  const timers = new Set();
  const intervals = new Set();
  const cleanups = [];
  let disposed = false;

  // A listener's options with the viewer's signal (a listener that brings its own signal keeps it).
  const withSignal = options => {
    if (options == null || typeof options === 'boolean') return {capture: Boolean(options), signal};
    return options.signal ? options : {...options, signal};
  };
  const listen = (target, type, listener, options) => {
    if (disposed || !target?.addEventListener) return;
    target.addEventListener(type, listener, withSignal(options));
  };

  const tracked = Base => (Base ? class extends Base {
    constructor(callback, ...rest) {
      super((...args) => { if (!disposed) callback(...args); }, ...rest);
      if (disposed) super.disconnect();
      else observers.add(this);
    }
  } : Base);
  const ResizeObserver = tracked(win.ResizeObserver);
  const MutationObserver = tracked(win.MutationObserver);

  const requestAnimationFrame = callback => {
    if (disposed) return 0;
    const id = win.requestAnimationFrame(time => { frames.delete(id); if (!disposed) callback(time); });
    frames.add(id);
    return id;
  };
  const cancelAnimationFrame = id => { frames.delete(id); win.cancelAnimationFrame(id); };
  const setTimeout = (callback, delay, ...args) => {
    if (disposed) return 0;
    const id = win.setTimeout(() => { timers.delete(id); if (!disposed) callback(...args); }, delay);
    timers.add(id);
    return id;
  };
  const clearTimeout = id => { timers.delete(id); win.clearTimeout(id); };
  const setInterval = (callback, delay, ...args) => {
    if (disposed) return 0;
    const id = win.setInterval(() => { if (!disposed) callback(...args); }, delay);
    intervals.add(id);
    return id;
  };
  const clearInterval = id => { intervals.delete(id); win.clearInterval(id); };

  // A page object the viewer listens on but does not own (a media query list, the page's fonts, the lab page's header
  // buttons): its listeners carry the signal; everything else is the object's own.
  const signalled = target => (target ? new Proxy(target, {
    get(object, name) {
      if (name === 'addEventListener') return (type, listener, options) => listen(object, type, listener, options);
      const value = Reflect.get(object, name, object);
      return typeof value === 'function' ? value.bind(object) : value;
    },
    set(object, name, value) { return Reflect.set(object, name, value, object); },
  }) : target);
  const matchMedia = query => signalled(win.matchMedia?.(query));

  // A request answered after dispose is never handed back: its promise stays pending, so no continuation runs against a
  // disposed viewer (a face descriptor, an Inspect answer, a Properties answer).
  const guard = promise => new Promise((resolve, reject) => {
    Promise.resolve(promise).then(value => { if (!disposed) resolve(value); }, error => { if (!disposed) reject(error); });
  });
  const fetch = (...args) => guard(win.fetch(...args));

  const addEventListener = (type, listener, options) => listen(win, type, listener, options);
  const removeEventListener = (type, listener, options) => win.removeEventListener(type, listener, options);

  // The viewer's `window` and `globalThis`: the page's, with the registrations above. Everything else passes through
  // (reads bound to the page's window, writes such as window.labApp land on it).
  const own = {addEventListener, removeEventListener, matchMedia, ResizeObserver, MutationObserver, requestAnimationFrame,
    cancelAnimationFrame, setTimeout, clearTimeout, setInterval, clearInterval, fetch};
  const window = new Proxy(win, {
    get(target, name) {
      if (Object.hasOwn(own, name)) return own[name];
      const value = Reflect.get(target, name, target);
      // Functions called off the window (getComputedStyle, fetch) keep it as `this`; classes (GestureEvent) stay as they are.
      return typeof value === 'function' && !/^[A-Z]/.test(String(name)) ? value.bind(target) : value;
    },
    set(target, name, value) { return Reflect.set(target, name, value, target); },
  });

  return {
    signal,
    get disposed() { return disposed; },
    listen, withSignal, window, matchMedia, signalled, addEventListener, removeEventListener, guard, fetch,
    ResizeObserver, MutationObserver, requestAnimationFrame, cancelAnimationFrame, setTimeout, clearTimeout, setInterval, clearInterval,
    // More to undo at dispose (the library's viewer and display, the root's markup), run in the order added.
    onDispose(cleanup) { if (disposed) cleanup(); else cleanups.push(cleanup); },
    counts: () => ({observers: observers.size, frames: frames.size, timers: timers.size, intervals: intervals.size, cleanups: cleanups.length}),
    dispose() {
      if (disposed) return false;
      disposed = true;
      controller.abort();
      for (const observer of observers) observer.disconnect();
      observers.clear();
      for (const id of frames) win.cancelAnimationFrame(id);
      frames.clear();
      for (const id of timers) win.clearTimeout(id);
      timers.clear();
      for (const id of intervals) win.clearInterval(id);
      intervals.clear();
      const errors = [];
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch (error) { errors.push(error); }
      }
      if (errors.length) throw errors[0];
      return true;
    },
  };
}

// Review of 2.3: a module's timers and frames, taken from the viewer it belongs to. `owner` is the viewer's document
// (main.js's scoped document, whose defaultView is the lifecycle's window) or its window; a module the viewer made then
// schedules through the lifecycle, so dispose() cancels what is still queued and nothing runs against a disposed viewer.
// Anywhere else (the lab's unit tests, a page with no viewer) they are the page's own, read at each call.
export function viewerTimers(owner) {
  const win = () => {
    const candidate = owner?.defaultView ?? owner;
    return typeof candidate?.setTimeout === 'function' ? candidate : globalThis;
  };
  return {
    setTimeout: (callback, delay, ...args) => win().setTimeout(callback, delay, ...args),
    clearTimeout: id => win().clearTimeout(id),
    requestAnimationFrame: callback => win().requestAnimationFrame(callback),
    cancelAnimationFrame: id => win().cancelAnimationFrame(id),
    fetch: (...args) => win().fetch(...args),
    // Card 2.33: the owner's ResizeObserver (the viewer's tracked one through its document), so an observer made in a
    // module is disconnected at dispose; its callback never reads the emptied root.
    get ResizeObserver() { return win().ResizeObserver; },
  };
}
