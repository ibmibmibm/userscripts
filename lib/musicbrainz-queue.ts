import { abortReason } from "./timeout-signal";

/** The MusicBrainz web service allows an average of one request per second per IP address. */
export const MB_REQUEST_GAP_MS = 1000;

/**
 * Runs `task` when its turn comes. When `signal` aborts before the task starts, it rejects at once
 * with the abort reason and never runs `task`; its turn does nothing and goes to the next request.
 */
export type RequestQueue = <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

export interface RequestQueueOptions {
  /** Least time in ms between the starts of two tasks. */
  gap?: number;
  /** A monotonic clock in ms. The default is performance.now, which a change of the system clock does not move. */
  now?: () => number;
  /** Waits `ms` ms. It may end early when `signal` aborts; the queue does not wait for it then. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Waits `ms` ms, or until `signal` aborts. It clears its timer and listener either way. */
function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}

/**
 * Makes a queue that starts tasks one after the other, in call order, each at least `gap` ms after
 * the previous task actually started. A timer can wake early or late, so the wait is measured again
 * after each sleep instead of trusting a planned start time. The next turn does not wait for a task
 * to finish, and a task that fails does not block the queue. Make one per script instance and send
 * every web service request through it.
 *
 * The queue spaces the requests of one script instance only. It cannot see the requests of other
 * tabs, other scripts or other programs, so together they can still go over the per-IP limit and get
 * HTTP 503. mbGetJson adds a random jitter to its 503 retry wait so that such tabs do not retry together.
 */
export function createRequestQueue(opts: RequestQueueOptions = {}): RequestQueue {
  const gap = opts.gap ?? MB_REQUEST_GAP_MS;
  const now = opts.now ?? (() => performance.now());
  const sleep = opts.sleep ?? defaultSleep;
  let lastStart = -Infinity;
  let queue: Promise<void> = Promise.resolve();
  return <T>(task: () => Promise<T>, signal?: AbortSignal) =>
    new Promise<T>((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortReason(signal));
        return;
      }
      // Set once the caller has an answer: the abort reason, or the task has started.
      let settled = false;
      let wake = () => {};
      // Resolves when the signal aborts before the task starts, so that a waiting turn ends at once.
      const aborted = new Promise<void>((r) => (wake = r));
      const onAbort = () => {
        if (settled) return;
        settled = true;
        reject(abortReason(signal!));
        wake();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const turn = queue.then(async () => {
        if (settled) return;
        for (let wait = lastStart + gap - now(); wait > 0; wait = lastStart + gap - now()) {
          await (signal ? Promise.race([sleep(wait, signal), aborted]) : sleep(wait));
          if (settled) return;
        }
        // Check, record the start and start the task in one step, so that an abort cannot come
        // between them. The turn ends here: the next turn does not wait for the task to finish.
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        lastStart = now();
        let started: Promise<T>;
        try {
          started = task();
        } catch (e) {
          started = Promise.reject(e);
        }
        started.then(resolve, reject);
      });
      turn.catch((e) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        reject(e);
      });
      queue = turn.catch(() => {});
    });
}
