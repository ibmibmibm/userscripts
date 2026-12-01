/**
 * Translates one batch of lines into the target language and returns one line for each input line.
 * Google Translate is the only one now. A Gemini translator can implement the same interface later.
 */
export interface Translator {
  /** An abort of signal stops the request and rejects. */
  translate(lines: string[], target: string, signal?: AbortSignal): Promise<string[]>;
}

export const GOOGLE_URL = "https://translate.googleapis.com/translate_a/single";

/** The lines of a translate_a/single answer: the text of every answer[0][i][0], split on "\n". */
export function parseGoogleAnswer(json: string): string[] {
  const answer = JSON.parse(json) as unknown;
  if (!Array.isArray(answer) || !Array.isArray(answer[0])) throw new Error("Unexpected answer");
  const text = (answer[0] as unknown[]).map((part) => (Array.isArray(part) && typeof part[0] === "string" ? part[0] : "")).join("");
  return text.replace(/\n$/, "").split("\n");
}

/** The free Google Translate endpoint. postForm POSTs a form, stops when signal aborts, and resolves the response text. */
export function googleTranslator(postForm: (url: string, form: Record<string, string>, signal?: AbortSignal) => Promise<string>): Translator {
  return {
    async translate(lines, target, signal) {
      const url = `${GOOGLE_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`;
      return parseGoogleAnswer(await postForm(url, { q: lines.join("\n") }, signal));
    },
  };
}

export const BATCH_LINES = 100;
export const BATCH_CHARS = 6000;

/** Split lines into batches of at most BATCH_LINES lines and about BATCH_CHARS characters. */
export function batches(lines: string[]): { start: number; lines: string[] }[] {
  const out: { start: number; lines: string[] }[] = [];
  let current: string[] = [];
  let chars = 0;
  let start = 0;
  lines.forEach((line, i) => {
    if (current.length > 0 && (current.length >= BATCH_LINES || chars + line.length > BATCH_CHARS)) {
      out.push({ start, lines: current });
      current = [];
      chars = 0;
      start = i;
    }
    current.push(line);
    chars += line.length + 1;
  });
  if (current.length > 0) out.push({ start, lines: current });
  return out;
}

/** A translated line, or null when the translation of a nonempty line is blank. */
function checked(line: string, translation: string): string | null {
  const text = translation.trim();
  return text || !line.trim() ? text : null;
}

/** Run a request, and run it again once when it fails, unless noRetry() is true by then. */
async function withRetry<T>(call: () => Promise<T>, noRetry: () => boolean): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (noRetry()) throw e;
    return await call();
  }
}

/**
 * The most requests that translateBatch makes for the halves of one batch, retries included. It is
 * enough to find one bad line in a full batch (two requests on each of 7 levels), but a translator
 * that merges every answer into one line costs 17 requests for a batch, not 199.
 */
export const SPLIT_REQUESTS = 16;

/**
 * Translate one batch. If the answer has a different number of lines, translate each half of the
 * batch again, down to single lines, so that one bad line costs few extra requests. The halves of
 * a batch together make at most SPLIT_REQUESTS requests. A line is null when its request fails
 * twice, when its translation is blank, when the batch has no requests left for it, or when
 * signal aborts before or during its request. Every request gets signal, and no request starts
 * after it aborts. budget is for the halves; a caller leaves it out.
 */
export async function translateBatch(
  lines: string[],
  target: string,
  translator: Translator,
  signal?: AbortSignal,
  budget?: { left: number },
): Promise<(string | null)[]> {
  const cancelled = () => signal?.aborted === true;
  const failed = () => lines.map(() => null);
  // Spend one request of the budget, or return false when none is left. The whole batch is free.
  const spend = () => {
    if (!budget) return true;
    if (budget.left <= 0) return false;
    budget.left -= 1;
    return true;
  };
  if (cancelled() || !spend()) return failed();
  let result: string[];
  try {
    // The retry is skipped when the budget has no request left for it.
    result = await withRetry(() => translator.translate(lines, target, signal), () => cancelled() || !spend());
  } catch {
    return failed();
  }
  if (result.length === lines.length) return result.map((t, i) => checked(lines[i], t));
  if (lines.length === 1) return [checked(lines[0], result.join(" "))];
  const halves = budget ?? { left: SPLIT_REQUESTS };
  const half = Math.ceil(lines.length / 2);
  const head = await translateBatch(lines.slice(0, half), target, translator, signal, halves);
  const tail = await translateBatch(lines.slice(half), target, translator, signal, halves);
  return [...head, ...tail];
}

/**
 * Translate every line in batches, in order. onBatch receives the first index and the translated
 * lines of each batch as it arrives; a failed line is null. Stops early, also inside a batch, when
 * signal aborts, and reports no batch after that.
 */
export async function translateAll(
  lines: string[],
  target: string,
  translator: Translator,
  onBatch: (start: number, translated: (string | null)[]) => void,
  signal?: AbortSignal,
): Promise<void> {
  for (const batch of batches(lines)) {
    if (signal?.aborted) return;
    const translated = await translateBatch(batch.lines, target, translator, signal);
    // A late answer of a request whose manager could not stop it is dropped here.
    if (signal?.aborted) return;
    onBatch(batch.start, translated);
  }
}
