import { gmRequest, successText, type GmDetails, type GmRequest } from "../../../lib/gm-request";

export type { GmDetails, GmRequest };

/** A request with no answer after this long fails. */
const TIMEOUT_MS = 15000;

/** POST a form through the userscript manager (cross-origin). A non-2xx status rejects. */
export async function gmPostForm(url: string, form: Record<string, string>, request: GmRequest): Promise<string> {
  const r = await gmRequest(
    {
      method: "POST",
      url,
      data: new URLSearchParams(form).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
      timeout: TIMEOUT_MS,
    },
    request,
  );
  return successText(r);
}
