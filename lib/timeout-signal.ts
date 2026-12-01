/**
 * A signal that aborts after `ms` ms with a TimeoutError, or earlier when `signal` aborts, with the
 * reason of `signal`. Pass it to fetch so a request that hangs gives up. It uses AbortSignal.timeout
 * and AbortSignal.any when the browser has them, and an AbortController with a timer when it does not.
 */
export function timeoutSignal(ms: number, signal?: AbortSignal): AbortSignal {
  const timeout = typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : fallbackTimeout(ms);
  if (!signal) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([signal, timeout]);
  return fallbackAny([signal, timeout]);
}

function fallbackTimeout(ms: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
  return controller.signal;
}

function fallbackAny(signals: AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const aborted = signals.find((s) => s.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const listeners = signals.map((s) => {
    const listener = () => {
      controller.abort(s.reason);
      signals.forEach((t, i) => t.removeEventListener("abort", listeners[i]));
    };
    s.addEventListener("abort", listener);
    return listener;
  });
  return controller.signal;
}

/**
 * The abort reason of `signal`. A browser that gives no reason leaves it undefined; then this is an
 * AbortError. Any other reason, null too, is kept as it is.
 */
export function abortReason(signal: AbortSignal): unknown {
  return signal.reason !== undefined ? signal.reason : new DOMException("The operation was aborted.", "AbortError");
}

/**
 * Throws the abort reason when `signal` has aborted, like AbortSignal.prototype.throwIfAborted,
 * which older browsers do not have. A signal from a browser that gives no reason throws an AbortError.
 */
export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortReason(signal);
}
