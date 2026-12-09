/**
 * Trailing-edge debounce: collapses a burst of calls into a single invocation
 * that runs `ms` milliseconds after the last call. Always invokes with the
 * latest arguments. Returns a function with a `.cancel()` for cleanup.
 */
export function debounce<Args extends unknown[]>(
  fn: (...args: Args) => void,
  ms: number,
): ((...args: Args) => void) & { cancel: () => void; flush: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  let latestArgs: Args | null = null

  const debounced = (...args: Args) => {
    latestArgs = args
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      const args = latestArgs
      latestArgs = null
      if (args) fn(...args)
    }, ms)
  }

  debounced.cancel = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    latestArgs = null
  }

  debounced.flush = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    if (latestArgs) {
      fn(...latestArgs)
      latestArgs = null
    }
  }

  return debounced
}
