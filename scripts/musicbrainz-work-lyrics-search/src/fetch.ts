import { gmRequest, isSuccess, successText, type GmDetails, type GmRequest } from "../../../lib/gm-request";

export type { GmDetails, GmRequest };

/**
 * GET a page through the userscript manager (cross-origin, with the site's cookies).
 * A response with the site's emptyStatus resolves to "" (no hits); other non-2xx statuses reject.
 */
export async function gmFetchText(url: string, charset: string | undefined, request: GmRequest, emptyStatus?: number): Promise<string> {
  const details: Parameters<typeof gmRequest>[0] = { method: "GET", url, timeout: 15000 };
  if (charset) details.overrideMimeType = `text/html; charset=${charset}`;
  const r = await gmRequest(details, request);
  if (!isSuccess(r.status) && r.status === emptyStatus) return "";
  return successText(r);
}
