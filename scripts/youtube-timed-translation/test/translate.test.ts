import {
  BATCH_CHARS,
  BATCH_LINES,
  batches,
  googleTranslator,
  parseGoogleAnswer,
  SPLIT_REQUESTS,
  translateAll,
  translateBatch,
  type Translator,
} from "../src/translate";

/** A translate_a/single answer with these [translation, source] segments. */
const google = (segments: [string, string][]) => JSON.stringify([segments.map(([t, o]) => [t, o, null, null, 10]), null, "en"]);

describe("parseGoogleAnswer", () => {
  it("gives each line the translations of the segments of its source text", () => {
    const answer = google([
      ["那你是如何進入數學領域的呢？\n", "So how did you get into mathematics?\n"],
      ["我一開始是做物理的，", "I was doing physics at first, "],
      ["然後我意識到我更喜歡證明。", "then I realized I liked the proofs more."],
    ]);
    const lines = ["So how did you get into mathematics?", "I was doing physics at first, then I realized I liked the proofs more."];
    expect(parseGoogleAnswer(answer, lines)).toEqual(["那你是如何進入數學領域的呢？", "我一開始是做物理的，然後我意識到我更喜歡證明。"]);
  });

  it("matches no line that a segment joins with another, also when the newline count is right", () => {
    // Google joined "so we" and "went home." into one sentence and put its newline elsewhere.
    const answer = google([
      ["你好。\n", "Hello.\n"],
      ["所以我們回家\n了。\n", "so we\nwent home.\n"],
      ["再見。", "Bye."],
    ]);
    expect(parseGoogleAnswer(answer, ["Hello.", "so we", "went home.", "Bye."])).toEqual(["你好。", null, null, "再見。"]);
  });

  it("matches no line whose source text in the answer is another text", () => {
    const answer = google([
      ["一二\n", "one two\n"],
      ["三", "three"],
    ]);
    expect(parseGoogleAnswer(answer, ["one", "two three"])).toEqual([null, null]);
    expect(parseGoogleAnswer(google([["一\n", "one\n"], ["二\n", "two\n"], ["三", "three"]]), ["one", "two"])).toEqual([null, null]);
    expect(parseGoogleAnswer(JSON.stringify([[["一\n二", null]]]), ["one", "two"])).toEqual([null, null]);
  });

  it("gives a single line the whole translation", () => {
    expect(parseGoogleAnswer(google([["一\n", "one "], ["二", "two"]]), ["one two"])).toEqual(["一 二"]);
  });

  it("matches no single line whose source text in the answer is another text", () => {
    expect(parseGoogleAnswer(google([["Au revoir.", "Goodbye."]]), ["Hello."])).toEqual([null]);
    expect(parseGoogleAnswer(JSON.stringify([[["Bonjour.", null]]]), ["Hello."])).toEqual([null]);
  });

  it("rejects an answer of another shape", () => {
    expect(() => parseGoogleAnswer("{}", ["a"])).toThrow("Unexpected answer");
  });
});

describe("googleTranslator", () => {
  it("posts the lines joined with newlines to the target language", async () => {
    const calls: [string, Record<string, string>][] = [];
    const t = googleTranslator(async (url, form) => {
      calls.push([url, form]);
      return google([["一\n", "one\n"], ["二", "two"]]);
    });
    await expect(t.translate(["one", "two"], "zh-TW")).resolves.toEqual(["一", "二"]);
    expect(calls).toEqual([["https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW&dt=t", { q: "one\ntwo" }]]);
  });

  it("translates the lines of a joined segment again, and returns only matched lines", async () => {
    const forms: string[] = [];
    const t = googleTranslator(async (_url, form) => {
      forms.push(form.q);
      if (form.q === "Hello.\nso we\nwent home.") return google([["你好。\n", "Hello.\n"], ["所以我們回家\n了。", "so we\nwent home."]]);
      return google([["所以我們\n", "so we\n"], ["回家了。", "went home."]]);
    });
    await expect(translateBatch(["Hello.", "so we", "went home."], "zh-TW", t)).resolves.toEqual(["你好。", "所以我們", "回家了。"]);
    expect(forms).toEqual(["Hello.\nso we\nwent home.", "so we\nwent home."]);
  });

  it("passes the signal on to the request", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const t = googleTranslator(async (_url, _form, signal) => {
      seen.push(signal);
      return google([["一", "one"]]);
    });
    const signal = new AbortController().signal;
    await t.translate(["one"], "zh-TW", signal);
    expect(seen[0] === signal).toBe(true);
  });
});

describe("batches", () => {
  it("cuts at BATCH_LINES lines and at about BATCH_CHARS characters", () => {
    const short = Array.from({ length: BATCH_LINES * 2 + 5 }, (_, i) => `line ${i}`);
    expect(batches(short).map((b) => [b.start, b.lines.length])).toEqual([[0, BATCH_LINES], [BATCH_LINES, BATCH_LINES], [BATCH_LINES * 2, 5]]);
    const long = Array.from({ length: 5 }, () => "x".repeat(BATCH_CHARS / 2));
    expect(batches(long).map((b) => b.lines.length)).toEqual([1, 1, 1, 1, 1]);
    expect(batches([])).toEqual([]);
  });
});

function fake(answer: (lines: string[]) => (string | null)[] | Error): Translator & { calls: string[][]; signals: (AbortSignal | undefined)[] } {
  const calls: string[][] = [];
  const signals: (AbortSignal | undefined)[] = [];
  return {
    calls,
    signals,
    async translate(lines, _target, signal) {
      calls.push(lines);
      signals.push(signal);
      const r = answer(lines);
      if (r instanceof Error) throw r;
      return r;
    },
  };
}

describe("translateBatch", () => {
  it("returns the translated lines", async () => {
    const t = fake((lines) => lines.map((l) => ` <${l}> `));
    await expect(translateBatch(["a", "b"], "ja", t)).resolves.toEqual(["<a>", "<b>"]);
  });

  it("translates each half again when the line count differs", async () => {
    const t = fake((lines) => (lines.length > 1 ? ["merged"] : [`<${lines[0]}>`]));
    await expect(translateBatch(["a", "b"], "ja", t)).resolves.toEqual(["<a>", "<b>"]);
    expect(t.calls).toEqual([["a", "b"], ["a"], ["b"]]);
  });

  it("goes down to single lines only in the half with the bad line", async () => {
    const t = fake((lines) => (lines.includes("c") && lines.length > 1 ? ["merged"] : lines.map((l) => `<${l}>`)));
    await expect(translateBatch(["a", "b", "c", "d"], "ja", t)).resolves.toEqual(["<a>", "<b>", "<c>", "<d>"]);
    expect(t.calls).toEqual([["a", "b", "c", "d"], ["a", "b"], ["c", "d"], ["c"], ["d"]]);
  });

  it("finds one bad line in a full batch within the split budget", async () => {
    const lines = Array.from({ length: BATCH_LINES }, (_, i) => `${i}`);
    const t = fake((l) => (l.includes("0") && l.length > 1 ? ["merged"] : l.map((x) => `<${x}>`)));
    await expect(translateBatch(lines, "ja", t)).resolves.toEqual(lines.map((l) => `<${l}>`));
    expect(t.calls.length).toBeLessThanOrEqual(1 + SPLIT_REQUESTS);
  });

  it("stops splitting a batch whose answers always have the wrong line count, and marks the rest as failed", async () => {
    const lines = Array.from({ length: BATCH_LINES }, (_, i) => `${i}`);
    const t = fake(() => ["merged"]);
    const result = await translateBatch(lines, "ja", t);
    expect(t.calls).toHaveLength(1 + SPLIT_REQUESTS);
    expect(result).toHaveLength(BATCH_LINES);
    expect(result.filter((r) => r === null).length).toBeGreaterThan(BATCH_LINES / 2);
  });

  it("counts a retry of a split request against the budget", async () => {
    const lines = Array.from({ length: BATCH_LINES }, (_, i) => `${i}`);
    const t = fake((l) => (l.length > 1 ? ["merged"] : new Error("HTTP 500")));
    await expect(translateBatch(lines, "ja", t)).resolves.toEqual(lines.map(() => null));
    expect(t.calls).toHaveLength(1 + SPLIT_REQUESTS);
  });

  it("translates the unmatched lines again as one batch, and halves them when none matches", async () => {
    const t = fake((lines) => lines.map((l) => (lines.length > 2 && (l === "b" || l === "c") ? null : `<${l}>`)));
    await expect(translateBatch(["a", "b", "c", "d"], "ja", t)).resolves.toEqual(["<a>", "<b>", "<c>", "<d>"]);
    expect(t.calls).toEqual([["a", "b", "c", "d"], ["b", "c"]]);
    const none = fake((lines) => lines.map((l) => (lines.length > 1 ? null : `<${l}>`)));
    await expect(translateBatch(["a", "b"], "ja", none)).resolves.toEqual(["<a>", "<b>"]);
    expect(none.calls).toEqual([["a", "b"], ["a"], ["b"]]);
  });

  it("marks a line failed when it stays unmatched alone, and stops at the budget", async () => {
    const lines = Array.from({ length: BATCH_LINES }, (_, i) => `${i}`);
    const one = fake((l) => l.map((x) => (x === "0" ? null : `<${x}>`)));
    const result = await translateBatch(lines, "ja", one);
    expect(one.calls).toEqual([lines, ["0"]]);
    expect(result).toEqual([null, ...lines.slice(1).map((l) => `<${l}>`)]);
    const never = fake((l) => l.map(() => null));
    expect(await translateBatch(lines, "ja", never)).toEqual(lines.map(() => null));
    expect(never.calls).toHaveLength(1 + SPLIT_REQUESTS);
  });

  it("marks a blank translation of a nonempty line as failed", async () => {
    const t = fake((lines) => lines.map((l) => (l === "b" || l === "" ? "  " : `<${l}>`)));
    await expect(translateBatch(["a", "b", ""], "ja", t)).resolves.toEqual(["<a>", null, ""]);
    const empty = googleTranslator(async () => JSON.stringify([[]]));
    await expect(translateBatch(["a"], "ja", empty)).resolves.toEqual([null]);
    await expect(translateBatch(["a", "b"], "ja", empty)).resolves.toEqual([null, null]);
  });

  it("translates a line with a blank translation again alone", async () => {
    const t = fake((lines) => lines.map((l) => (l === "a" && lines.length > 1 ? "  " : `<${l}>`)));
    await expect(translateBatch(["a", "b"], "ja", t)).resolves.toEqual(["<a>", "<b>"]);
    expect(t.calls).toEqual([["a", "b"], ["a"]]);
  });

  it("tries a failed batch once more, then marks its lines as failed", async () => {
    let n = 0;
    const flaky = fake((lines) => (n++ === 0 ? new Error("HTTP 429") : lines.map((l) => l.toUpperCase())));
    await expect(translateBatch(["a"], "ja", flaky)).resolves.toEqual(["A"]);
    const down = fake(() => new Error("Request failed"));
    await expect(translateBatch(["a", "b"], "ja", down)).resolves.toEqual([null, null]);
    expect(down.calls.length).toBe(2);
  });

  it("marks only the lines of a failed half as failed", async () => {
    const t = fake((lines) => (lines.length > 1 ? ["merged"] : lines[0] === "b" ? new Error("HTTP 500") : [`<${lines[0]}>`]));
    await expect(translateBatch(["a", "b"], "ja", t)).resolves.toEqual(["<a>", null]);
  });

  it("starts no request for the halves after a cancel during a mismatched answer", async () => {
    const controller = new AbortController();
    const t = fake(() => {
      controller.abort();
      return ["merged"];
    });
    const lines = Array.from({ length: BATCH_LINES }, (_, i) => `${i}`);
    await expect(translateBatch(lines, "ja", t, controller.signal)).resolves.toEqual(lines.map(() => null));
    expect(t.calls).toHaveLength(1);
    expect(t.signals[0] === controller.signal).toBe(true);
  });

  it("does not try a failed request again after a cancel", async () => {
    const controller = new AbortController();
    const t = fake(() => {
      controller.abort();
      return new Error("HTTP 429");
    });
    await expect(translateBatch(["a"], "ja", t, controller.signal)).resolves.toEqual([null]);
    expect(t.calls).toHaveLength(1);
  });
});

describe("translateAll", () => {
  it("reports each batch with its first index and stops when cancelled", async () => {
    const lines = Array.from({ length: BATCH_LINES + 1 }, (_, i) => `${i}`);
    const seen: [number, number][] = [];
    await translateAll(lines, "ja", fake((l) => l), (start, t) => seen.push([start, t.length]));
    expect(seen).toEqual([[0, BATCH_LINES], [BATCH_LINES, 1]]);
    const none: number[] = [];
    await translateAll(lines, "ja", fake((l) => l), (start) => none.push(start), AbortSignal.abort());
    expect(none).toEqual([]);
  });

  it("reports no batch and starts no request after a cancel inside a split batch", async () => {
    const controller = new AbortController();
    const t = fake((l) => {
      controller.abort();
      return l.length > 1 ? ["merged"] : l;
    });
    const seen: number[] = [];
    await translateAll(["a", "b", "c"], "ja", t, (start) => seen.push(start), controller.signal);
    expect(t.calls).toHaveLength(1);
    expect(seen).toEqual([]);
  });
});
