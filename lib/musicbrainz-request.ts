import type { RequestQueue } from "./musicbrainz-queue";
import { timeoutSignal } from "./timeout-signal";

/** A request with no answer after this long fails. */
const TIMEOUT_MS = 15000;

/** Most random time in ms added to each 503 retry wait. */
const RETRY_JITTER_MS = 1000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface MbGetOptions {
  /** Every attempt, each retry too, waits for its turn here. */
  queue: RequestQueue;
  fetchFn?: typeof fetch;
  /** Waits between 503 retries. */
  sleep?: (ms: number) => Promise<void>;
  /** How many times to try again after a 503. The default is 0. */
  retries503?: number;
  /** Wait in ms before each 503 retry, before the jitter. The default is 2000. */
  retryDelayMs?: number;
  /**
   * Gives a number from 0 up to 1 that sets the jitter: up to 1000 ms more on each 503 retry wait, so
   * that tabs that got a 503 together do not all retry at the same time. The default is Math.random,
   * but when `sleep` is given and `random` is not, the jitter is 0, so a test sees exact waits.
   */
  random?: () => number;
  /** Abort to drop a request that is no longer needed. It sends nothing if it aborts before its turn. */
  signal?: AbortSignal;
  /** Makes the error for a 404, in place of the usual HTTP error. */
  notFound?: () => Error;
}

/**
 * GETs JSON from the MusicBrainz web service through the request queue. A 503 is tried again up to
 * `retries503` times, after `retryDelayMs` plus a random jitter of up to one second. Another non-2xx
 * status, or the last 503, rejects with "MusicBrainz responded with HTTP <n>", or with the error of
 * `notFound` for a 404.
 */
export async function mbGetJson(url: string, opts: MbGetOptions): Promise<unknown> {
  const fetchFn = opts.fetchFn ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const retries = opts.retries503 ?? 0;
  const delay = opts.retryDelayMs ?? 2000;
  const random = opts.random ?? (opts.sleep ? () => 0 : Math.random);
  for (let attempt = 0; ; attempt++) {
    const res = await opts.queue(
      () => fetchFn(url, { headers: { Accept: "application/json" }, signal: timeoutSignal(TIMEOUT_MS, opts.signal) }),
      opts.signal,
    );
    if (res.status === 503 && attempt < retries) {
      await sleep(delay + Math.floor(random() * RETRY_JITTER_MS));
      continue;
    }
    if (res.status === 404 && opts.notFound) throw opts.notFound();
    if (!res.ok) throw new Error(`MusicBrainz responded with HTTP ${res.status}`);
    return res.json();
  }
}
