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
}

/** GM_xmlhttpRequest, or a fake of it in tests. */
export type GmRequest = (d: GmDetails) => void;

declare global {
  /** The request function of the userscript manager. A script that calls it must @grant it. */
  function GM_xmlhttpRequest(details: GmDetails): void;
}

/** True for a 2xx status. */
export function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

/**
 * Sends a request through the userscript manager (cross-origin). It resolves with the response
 * when one comes, whatever its status, and rejects with "Request failed" on a network error and
 * with "Timed out" when no answer comes in `details.timeout` ms.
 */
export function gmRequest(details: Omit<GmDetails, "onload" | "onerror" | "ontimeout">, request: GmRequest): Promise<GmResponse> {
  return new Promise<GmResponse>((resolve, reject) => {
    request({
      ...details,
      onload: (r) => resolve({ status: r.status, responseText: r.responseText }),
      onerror: () => reject(new Error("Request failed")),
      ontimeout: () => reject(new Error("Timed out")),
    });
  });
}

/** The response text for a 2xx status. Another status throws "HTTP <n>". */
export function successText(r: GmResponse): string {
  if (isSuccess(r.status)) return r.responseText;
  throw new Error(`HTTP ${r.status}`);
}
