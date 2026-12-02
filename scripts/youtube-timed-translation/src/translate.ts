/**
 * Translates one batch of lines into the target language. The answer has one entry for each input
 * line, in order: its translation, or null when the translator cannot tell which part of its answer
 * belongs to that line. Google Translate is the only one now. A Gemini translator can implement the
 * same interface later.
 */
export interface Translator {
  /** An abort of signal stops the request and rejects. */
  translate(lines: string[], target: string, signal?: AbortSignal): Promise<(string | null)[]>;
}

export const GOOGLE_URL = "https://translate.googleapis.com/translate_a/single";

/** Text with each run of white space made one space, and none at the ends. */
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();

/** True when the source text in an answer is the line, apart from white space. */
const isSource = (source: string, line: string) => squeeze(source) === squeeze(line);

/**
 * The translation of each line of a translate_a/single answer. The answer splits the text into
 * segments, and every answer[0][i] holds the translation of a segment and its source text. A
 * segment whose source has no newline inside belongs to one line, so its translation goes to that
 * line. A line is null when a segment joins it with another line, because the newlines of that
 * translation need not match the source, or when its source text in the answer is not the line.
 * A single line takes the whole translation when the whole source text is the line.
 */
export function parseGoogleAnswer(json: string, lines: string[]): (string | null)[] {
  const answer = JSON.parse(json) as unknown;
  if (!Array.isArray(answer) || !Array.isArray(answer[0])) throw new Error("Unexpected answer");
  const segments = (answer[0] as unknown[]).filter((part): part is unknown[] => Array.isArray(part) && typeof part[0] === "string");
  if (lines.length === 1) {
    const sources = segments.map((part) => part[1]);
    if (!sources.every((orig) => typeof orig === "string") || !isSource(sources.join(""), lines[0])) return [null];
    return [segments.map((part) => part[0] as string).join("").replace(/\s*\n\s*/g, " ")];
  }
  const source = lines.map(() => "");
  const translation = lines.map(() => "");
  const joined = new Set<number>();
  let line = 0;
  for (const [text, orig] of segments) {
    // Without the source text, no line can be checked.
    if (typeof orig !== "string") return lines.map(() => null);
    const touched = new Set<number>();
    orig.split("\n").forEach((piece, k) => {
      if (k > 0) line += 1;
      if (!piece) return;
      if (line < lines.length) source[line] += piece;
      touched.add(line);
    });
    // Source text after the last line: the answer is not about these lines.
    if ([...touched].some((t) => t >= lines.length)) return lines.map(() => null);
    if (touched.size === 1) translation[[...touched][0]] += (text as string).replace(/\n/g, "");
    else for (const t of touched) joined.add(t);
  }
  return lines.map((l, i) => (joined.has(i) || !isSource(source[i], l) ? null : translation[i]));
}

/** The free Google Translate endpoint. postForm POSTs a form, stops when signal aborts, and resolves the response text. */
export function googleTranslator(postForm: (url: string, form: Record<string, string>, signal?: AbortSignal) => Promise<string>): Translator {
  return {
    async translate(lines, target, signal) {
      const url = `${GOOGLE_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(target)}&dt=t`;
      return parseGoogleAnswer(await postForm(url, { q: lines.join("\n") }, signal), lines);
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
 * The most extra requests that translateBatch makes for one batch, retries included. It is
 * enough to find one bad line in a full batch (two requests on each of 7 levels), but a translator
 * that merges every answer into one line costs 17 requests for a batch, not 199.
 */
export const SPLIT_REQUESTS = 16;

/**
 * Translate one batch. If the answer has a different number of lines, or matches no line to its
 * translation, translate each half of the batch again, down to single lines, so that one bad line
 * costs few extra requests. If it matches only some lines, translate the other lines again as one
 * batch. A blank translation of a nonempty line counts as unmatched. These requests together make at most SPLIT_REQUESTS requests for a batch. A line is null
 * when its request fails twice, when its translation is blank, when the batch has no requests left
 * for it, or when signal aborts before or during its request. Every request gets signal, and no
 * request starts after it aborts. budget is for the extra requests; a caller leaves it out.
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
  let result: (string | null)[];
  try {
    // The retry is skipped when the budget has no request left for it.
    result = await withRetry(() => translator.translate(lines, target, signal), () => cancelled() || !spend());
  } catch {
    return failed();
  }
  if (lines.length === 1) {
    const text = result.includes(null) ? null : result.join(" ");
    return [text === null ? null : checked(lines[0], text)];
  }
  const matched = result.length === lines.length ? result : failed();
  const out = matched.map((t, i) => (t === null ? null : checked(lines[i], t)));
  // A blank translation counts as unmatched, so that it is translated again too.
  const unmatched = out.flatMap((t, i) => (t === null ? [i] : []));
  if (unmatched.length === 0) return out;
  const halves = budget ?? { left: SPLIT_REQUESTS };
  if (unmatched.length < lines.length) {
    const again = await translateBatch(unmatched.map((i) => lines[i]), target, translator, signal, halves);
    unmatched.forEach((i, k) => (out[i] = again[k]));
    return out;
  }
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
