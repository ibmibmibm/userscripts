export interface GmResponse {
  status: number;
  responseText: string;
}

/** The part of the GM_xmlhttpRequest details that the scripts use. */
export interface GmDetails {
  method: "GET" | "POST";
  url: string;
  /** The request body. */
  data?: string;
  headers?: Record<string, string>;
  /** Time in ms after which the request fails with ontimeout. */
  timeout: number;
  overrideMimeType?: string;
  onload: (r: GmResponse) => void;
  onerror: () => void;
  ontimeout: () => void;
  /** Called when the request is aborted. */
  onabort?: () => void;
}

/** What GM_xmlhttpRequest returns. Tampermonkey and Violentmonkey give an abort function. */
export interface GmControl {
  abort?: () => void;
}

/** GM_xmlhttpRequest, or a fake of it in tests. */
export type GmRequest = (d: GmDetails) => GmControl | void;

declare global {
  /** The request function of the userscript manager. A script that calls it must @grant it. */
  function GM_xmlhttpRequest(details: GmDetails): GmControl | void;
}

/** True for a 2xx status. */
export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/** The abort reason of a signal, or an AbortError when it has none. */
function abortReason(signal: AbortSignal): unknown {
  return signal.reason ?? new DOMException("The request was aborted.", "AbortError");
}

/**
 * Sends a request through the userscript manager (cross-origin). It resolves with the response
 * when one comes, whatever its status, and rejects with "Request failed" on a network error and
 * with "Timed out" when no answer comes in `details.timeout` ms. When `signal` aborts first, it
 * rejects with the reason of the signal (an AbortError by default) and aborts the request if the
 * manager gave an abort function. An aborted signal starts no request.
 */
export function gmRequest(
  details: Omit<GmDetails, "onload" | "onerror" | "ontimeout" | "onabort">,
  request: GmRequest,
  signal?: AbortSignal,
): Promise<GmResponse> {
  return new Promise<GmResponse>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    let control: GmControl | void = undefined;
    // True while the request function runs, so before its abort handle exists.
    let starting = true;
    // Set when the signal aborts during the request call.
    let abortOnReturn = false;
    let done = false;
    // The first answer or abort settles the promise; every later callback does nothing.
    const settle = (): boolean => {
      if (done) return false;
      done = true;
      signal?.removeEventListener("abort", onAbort);
      return true;
    };
    const onAbort = () => {
      // Reject first: an abort function can call onerror or onabort at once.
      if (!settle()) return;
      reject(abortReason(signal!));
      // During the request call there is no handle yet; it is aborted when the call returns.
      if (starting) abortOnReturn = true;
      else control?.abort?.();
    };
    // Listen before the call: the signal can abort while the request starts.
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      control = request({
        ...details,
        onload: (r) => {
          if (settle()) resolve({ status: r.status, responseText: r.responseText });
        },
        onerror: () => {
          if (settle()) reject(new Error("Request failed"));
        },
        ontimeout: () => {
          if (settle()) reject(new Error("Timed out"));
        },
        onabort: () => {
          if (settle()) reject(new DOMException("The request was aborted.", "AbortError"));
        },
      });
    } catch (e) {
      if (settle()) reject(e);
      return;
    } finally {
      starting = false;
    }
    if (abortOnReturn) control?.abort?.();
  });
}

/** The response text for a 2xx status. Another status throws "HTTP <n>". */
export function successText(r: GmResponse): string {
  if (isSuccess(r.status)) return r.responseText;
  throw new Error(`HTTP ${r.status}`);
}
