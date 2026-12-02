import { gmRequest, isSuccess, successText, type GmDetails, type GmRequest } from "../../../lib/gm-request";

export type { GmDetails, GmRequest };

/**
 * GET a page through the userscript manager (cross-origin, with the site's cookies).
 * A response with the site's emptyStatus resolves to "" (no hits); other non-2xx statuses reject.
 * `headers` go with the request as they are.
 */
export async function gmFetchText(
  url: string,
  charset: string | undefined,
  request: GmRequest,
  emptyStatus?: number,
  headers?: Record<string, string>,
): Promise<string> {
  const details: Parameters<typeof gmRequest>[0] = { method: "GET", url, timeout: 15000 };
  if (charset) details.overrideMimeType = `text/html; charset=${charset}`;
  if (headers) details.headers = headers;
  const r = await gmRequest(details, request);
  if (!isSuccess(r.status) && r.status === emptyStatus) return "";
  return successText(r);
}
