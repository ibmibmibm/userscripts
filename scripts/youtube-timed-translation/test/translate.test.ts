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

describe("parseGoogleAnswer", () => {
  it("joins the parts and splits them into lines", () => {
    const answer = JSON.stringify([
      [
        ["那你是如何進入數學領域的呢？\n", "So how did you get into mathematics?\n", null, null, 10],
        ["我一開始是做物理的，然後我意識到我更喜歡證明。", "I was doing physics at first and then I realized I liked the proofs more.", null, null, 10],
      ],
      null,
      "en",
    ]);
    expect(parseGoogleAnswer(answer)).toEqual(["那你是如何進入數學領域的呢？", "我一開始是做物理的，然後我意識到我更喜歡證明。"]);
  });

  it("rejects an answer of another shape", () => {
    expect(() => parseGoogleAnswer("{}")).toThrow("Unexpected answer");
  });
});

describe("googleTranslator", () => {
  it("posts the lines joined with newlines to the target language", async () => {
    const calls: [string, Record<string, string>][] = [];
    const t = googleTranslator(async (url, form) => {
      calls.push([url, form]);
      return JSON.stringify([[["一\n二", "one\ntwo"]]]);
    });
    await expect(t.translate(["one", "two"], "zh-TW")).resolves.toEqual(["一", "二"]);
    expect(calls).toEqual([["https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-TW&dt=t", { q: "one\ntwo" }]]);
  });

  it("passes the signal on to the request", async () => {
    const seen: (AbortSignal | undefined)[] = [];
    const t = googleTranslator(async (_url, _form, signal) => {
      seen.push(signal);
      return JSON.stringify([[["一", "one"]]]);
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

function fake(answer: (lines: string[]) => string[] | Error): Translator & { calls: string[][]; signals: (AbortSignal | undefined)[] } {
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

  it("marks a blank translation of a nonempty line as failed", async () => {
    const t = fake((lines) => lines.map((l) => (l === "b" || l === "" ? "  " : `<${l}>`)));
    await expect(translateBatch(["a", "b", ""], "ja", t)).resolves.toEqual(["<a>", null, ""]);
    const empty = googleTranslator(async () => JSON.stringify([[]]));
    await expect(translateBatch(["a"], "ja", empty)).resolves.toEqual([null]);
    await expect(translateBatch(["a", "b"], "ja", empty)).resolves.toEqual([null, null]);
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
