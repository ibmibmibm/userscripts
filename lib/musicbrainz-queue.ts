import { throwIfAborted } from "./timeout-signal";

/** The MusicBrainz web service allows an average of one request per second per IP address. */
export const MB_REQUEST_GAP_MS = 1000;

/**
 * Runs `task` when its turn comes. If `signal` has aborted by the time the turn comes, or while the
 * turn waits for the gap, it rejects with the abort reason, does not run `task`, and gives the turn
 * to the next request.
 */
export type RequestQueue = <T>(task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;

export interface RequestQueueOptions {
  /** Least time in ms between the starts of two tasks. */
  gap?: number;
  /** A monotonic clock in ms. The default is performance.now, which a change of the system clock does not move. */
  now?: () => number;
  /** Waits `ms` ms. */
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
      const turn = queue.then(async () => {
        throwIfAborted(signal);
        for (let wait = lastStart + gap - now(); wait > 0; wait = lastStart + gap - now()) {
          await sleep(wait);
          throwIfAborted(signal);
        }
        // Check, record the start and start the task in one step, so that an abort cannot come
        // between them. The turn ends here: the next turn does not wait for the task to finish.
        lastStart = now();
        let started: Promise<T>;
        try {
          started = task();
        } catch (e) {
          started = Promise.reject(e);
        }
        started.then(resolve, reject);
      });
      turn.catch(reject);
      queue = turn.catch(() => {});
    });
}
