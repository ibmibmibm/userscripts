import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { MARKER } from "../src/dom";
import { TimedTranslation, TRACK_TIMEOUT_MS } from "../src/main";
import { DEFAULTS, type Settings } from "../src/settings";
import type { Translator } from "../src/translate";
import { FIXTURES } from "./helpers";

const VIDEO = "omuJpoV-Ko4";
const REQUEST = `https://www.youtube.com/api/timedtext?v=${VIDEO}&lang=en&kind=asr&pot=TOKEN&tlang=zh-Hant`;
const BODY = readFileSync(`${FIXTURES}asr-en.json`, "utf8");
/** The only sentence of the fixture, which is on screen at 5 s. */
const SENTENCE = "Today I'm speaking with a French mathematician Hugo Duminil-Copin, the";
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/** What the fake translator answers: the lines, an error to throw, or a promise of them. */
type Answer = (lines: string[], target: string) => string[] | Error | Promise<string[] | Error>;
const prefixed: Answer = (lines, target) => lines.map((l) => `${target}:${l}`);

/**
 * A started app with a fake caption observer, a fetch that answers when told, and a translator
 * that records its targets. frame() runs one animation frame, and shown() is the line on screen.
 */
function setup(init: Partial<Settings> = {}) {
  const doc = new JSDOM(`<!doctype html><div id="movie_player"><video class="html5-main-video"></video></div>`, {
    url: `https://www.youtube.com/watch?v=${VIDEO}`,
  }).window.document;
  const player = doc.getElementById("movie_player")!;
  const video = player.querySelector("video")!;
  Object.defineProperty(video, "currentTime", { value: 5, writable: true });
  /** Report a timing entry: the player's XMLHttpRequest by default, or the script's own fetch. */
  let report: (url: string, initiatorType?: string) => void = () => {};
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(callback: (list: { getEntries(): { name: string; initiatorType: string }[] }) => void) {
        report = (name, initiatorType = "xmlhttprequest") => callback({ getEntries: () => [{ name, initiatorType }] });
      }
      observe() {}
    },
  );
  let next: FrameRequestCallback = () => {};
  let frames = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames++;
    next = callback;
    return 0;
  });
  const answers: ((response?: Response) => void)[] = [];
  const fetched: string[] = [];
  let body = BODY;
  /** Answer the next track loads with this body. */
  const setBody = (b: string) => (body = b);
  /** The signal of each fetch, in order. A fetch rejects with the reason of its signal when it aborts. */
  const signals: AbortSignal[] = [];
  vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
    fetched.push(url);
    const BODY = body;
    const signal = init?.signal ?? new AbortController().signal;
    signals.push(signal);
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      answers.push((response = new Response(BODY)) => resolve(response));
    });
  });
  const targets: string[] = [];
  /** The signal of each translation request, in order. */
  const translateSignals: (AbortSignal | undefined)[] = [];
  let answer = prefixed;
  const translator: Translator = {
    async translate(lines, target, signal) {
      targets.push(target);
      translateSignals.push(signal);
      const r = await answer(lines, target);
      if (r instanceof Error) throw r;
      return r;
    },
  };
  /** Hold every translation until its function in the returned list runs. */
  const hold = () => {
    const held: ((r: string[] | Error) => void)[] = [];
    answer = () => new Promise((resolve) => held.push(resolve));
    return held;
  };
  const setAnswer = (a: Answer) => (answer = a);
  const settings = { ...DEFAULTS, ...init };
  const app = new TimedTranslation(doc, settings, translator, () => {});
  app.start();
  const frame = () => next(0);
  frame();
  const shown = () => {
    frame();
    const box = player.querySelector<HTMLElement>(`.${MARKER}-box`)!;
    return box.hidden ? null : box.querySelector(`.${MARKER}-main`)!.textContent;
  };
  const active = () => player.classList.contains(`${MARKER}-active`);
  const frameCount = () => frames;
  return { app, doc, player, video, report, answers, fetched, signals, targets, translateSignals, hold, setAnswer, setBody, frame, frameCount, shown, active };
}

/** A json3 body with one sentence for each [text, start ms]; each sentence lasts one second. */
const json3 = (sentences: [string, number][]) =>
  JSON.stringify({ events: sentences.map(([utf8, tStartMs]) => ({ tStartMs, dDurationMs: 1000, segs: [{ utf8 }] })) });

describe("TimedTranslation", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // AbortSignal.timeout runs on a real timer; this one runs on the fake setTimeout.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
      return controller.signal;
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("loads the original track of the player's request and translates it", async () => {
    const { report, answers, fetched, targets, shown, active } = setup();
    report(REQUEST);
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).not.toContain("tlang");
    expect(fetched[0]).toContain("fmt=json3");
    answers[0]();
    await settle();
    expect(targets).toEqual(["zh-TW"]);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    expect(active()).toBe(true);
  });

  it("translates into the new language when the user changes it while the track loads", async () => {
    const { app, report, answers, targets } = setup();
    report(REQUEST);
    app.change({ target: "ja" });
    answers[0]();
    await settle();
    expect(targets).toEqual(["ja"]);
  });

  it("aborts the requests of a language that the user leaves, and keeps a run whose language stays", async () => {
    const { app, report, answers, targets, translateSignals, hold, shown } = setup({ target: "en" });
    const held = hold();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(targets).toEqual(["en"]);
    // A setting update with the same language does not start the translation again.
    app.change({ target: "en" });
    await settle();
    expect(targets).toEqual(["en"]);
    expect(translateSignals[0]!.aborted).toBe(false);
    app.change({ target: "ja" });
    await settle();
    expect(translateSignals[0]!.aborted).toBe(true);
    app.change({ target: "en" });
    await settle();
    expect(targets).toEqual(["en", "ja", "en"]);
    expect(translateSignals.map((s) => s!.aborted)).toEqual([true, true, false]);
    // A late answer of an aborted run is dropped.
    held[0]([`old:${SENTENCE}`]);
    held[1]([`ja:${SENTENCE}`]);
    await settle();
    expect(shown()).toBe(SENTENCE);
    held[2]([`en:${SENTENCE}`]);
    await settle();
    expect(shown()).toBe(`en:${SENTENCE}`);
  });

  it("aborts the translation requests of a track that the player leaves", async () => {
    const { report, answers, translateSignals, hold } = setup();
    hold();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(translateSignals[0]!.aborted).toBe(false);
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(translateSignals[0]!.aborted).toBe(true);
  });

  it("loads the last caption request when the user turns the script on", async () => {
    const { app, report, answers, fetched, targets } = setup({ enabled: false });
    report(REQUEST);
    expect(fetched).toHaveLength(0);
    app.change({ enabled: true });
    expect(fetched).toHaveLength(1);
    answers[0]();
    await settle();
    expect(targets).toEqual(["zh-TW"]);
  });

  it("ignores the caption request of another video", () => {
    const { report, fetched } = setup();
    report(REQUEST.replace(VIDEO, "adVideo0000"));
    expect(fetched).toHaveLength(0);
  });

  it("translates into the language chosen while the script was off", async () => {
    const { app, report, answers, targets, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    app.change({ enabled: false });
    app.change({ target: "ja" });
    expect(shown()).toBeNull();
    app.change({ enabled: true });
    await settle();
    expect(targets).toEqual(["zh-TW", "ja"]);
    expect(shown()).toBe(`ja:${SENTENCE}`);
  });

  it("drops a translation that finishes while the script is off, and translates into the new language", async () => {
    const { app, report, answers, targets, hold, setAnswer, shown } = setup();
    const held = hold();
    report(REQUEST);
    answers[0]();
    await settle();
    app.change({ enabled: false });
    app.change({ target: "ja" });
    held[0]([`zh-TW:${SENTENCE}`]);
    await settle();
    setAnswer(prefixed);
    app.change({ enabled: true });
    await settle();
    expect(targets).toEqual(["zh-TW", "ja"]);
    expect(shown()).toBe(`ja:${SENTENCE}`);
  });

  it("stops the translation when the script turns off, and starts it again when it turns on", async () => {
    const { app, report, answers, targets, hold, setAnswer, shown } = setup();
    const held = hold();
    report(REQUEST);
    answers[0]();
    await settle();
    app.change({ enabled: false });
    held[0](new Error("HTTP 429"));
    await settle();
    // No second try after the script turned off.
    expect(targets).toEqual(["zh-TW"]);
    setAnswer(prefixed);
    app.change({ enabled: true });
    await settle();
    expect(targets).toEqual(["zh-TW", "zh-TW"]);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("does not translate a track that arrives while the script is off", async () => {
    const { app, report, answers, targets } = setup();
    report(REQUEST);
    app.change({ enabled: false });
    answers[0]();
    await settle();
    expect(targets).toEqual([]);
    app.change({ enabled: true });
    await settle();
    expect(targets).toEqual(["zh-TW"]);
  });

  it("leaves a segmented track of the video to YouTube's captions", async () => {
    const { app, report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(active()).toBe(true);
    // A segment request drops the loaded track and its box.
    report(`${REQUEST}&sq=3`);
    expect(active()).toBe(false);
    expect(shown()).toBeNull();
    // Later requests of the video, and turning the script off and on, load nothing.
    report(`${REQUEST}&sq=4`);
    report(REQUEST.replace("lang=en", "lang=ja"));
    app.change({ enabled: false });
    app.change({ enabled: true });
    expect(fetched).toHaveLength(1);
    expect(active()).toBe(false);
    expect(shown()).toBeNull();
  });

  it("shows YouTube's captions while a new track loads and after it fails or has no sentences", async () => {
    const { report, answers, active, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(active()).toBe(true);
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(active()).toBe(false);
    expect(shown()).toBeNull();
    answers[1](new Response("", { status: 500 }));
    await settle();
    expect(active()).toBe(false);
    report(REQUEST.replace("lang=en", "lang=fr"));
    answers[2](new Response(`{"events":[]}`));
    await settle();
    expect(active()).toBe(false);
    expect(shown()).toBeNull();
    report(REQUEST.replace("lang=en", "lang=de"));
    answers[3]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("shows the original of a failed line and translates it again later without a reload", async () => {
    const { app, report, answers, targets, setAnswer, shown } = setup();
    setAnswer(() => new Error("HTTP 500"));
    report(REQUEST);
    answers[0]();
    await settle();
    expect(targets).toEqual(["zh-TW", "zh-TW"]);
    expect(shown()).toBe(SENTENCE);
    setAnswer(prefixed);
    app.change({ target: "ja" });
    await settle();
    app.change({ target: "zh-TW" });
    await settle();
    expect(targets).toEqual(["zh-TW", "zh-TW", "ja", "zh-TW"]);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    // Both languages are now in the cache.
    app.change({ target: "ja" });
    app.change({ target: "zh-TW" });
    await settle();
    expect(targets).toHaveLength(4);
  });

  it("loads the track chosen while the script was off, and shows YouTube's captions until it arrives", async () => {
    const { app, report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(active()).toBe(true);
    app.change({ enabled: false });
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(fetched).toHaveLength(1);
    app.change({ enabled: true });
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("lang=ja");
    expect(active()).toBe(false);
    expect(shown()).toBeNull();
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("shows the original of a line with a blank translation and translates it again later", async () => {
    const { app, report, answers, targets, setAnswer, shown } = setup({ showOriginal: false });
    setAnswer((lines) => lines.map(() => ""));
    report(REQUEST);
    answers[0]();
    await settle();
    expect(targets).toEqual(["zh-TW"]);
    expect(shown()).toBe(SENTENCE);
    setAnswer(prefixed);
    app.change({ target: "ja" });
    await settle();
    app.change({ target: "zh-TW" });
    await settle();
    expect(targets).toEqual(["zh-TW", "ja", "zh-TW"]);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("reads no player sizes between sentences", async () => {
    const { player, video, report, answers, frame, shown } = setup();
    let heights = 0;
    Object.defineProperty(player, "clientHeight", { get: () => (heights++, 600) });
    report(REQUEST);
    answers[0]();
    await settle();
    video.currentTime = 1;
    frame();
    frame();
    expect(heights).toBe(0);
    expect(shown()).toBeNull();
    video.currentTime = 5;
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    expect(heights).toBeGreaterThan(0);
  });

  it("reads no player sizes while the script is off, and looks up the video once", async () => {
    const { app, player, report, answers, frame } = setup();
    let heights = 0;
    Object.defineProperty(player, "clientHeight", { get: () => (heights++, 600) });
    const lookup = vi.spyOn(player, "querySelector");
    const videoLookups = () => lookup.mock.calls.filter(([s]) => s === "video.html5-main-video").length;
    frame();
    expect(heights).toBe(0);
    report(REQUEST);
    answers[0]();
    await settle();
    frame();
    frame();
    expect(heights).toBeGreaterThan(0);
    expect(videoLookups()).toBe(1);
    app.change({ enabled: false });
    heights = 0;
    frame();
    frame();
    expect(heights).toBe(0);
  });

  /** Put a new main video at this time into the player. */
  const addVideo = (doc: Document, player: HTMLElement, time: number) => {
    const fresh = doc.createElement("video");
    fresh.className = "html5-main-video";
    Object.defineProperty(fresh, "currentTime", { value: time, writable: true });
    player.append(fresh);
    return fresh;
  };

  it("stops reading the clock of a video that moved out of the player", async () => {
    const { doc, player, video, report, answers, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    doc.body.append(video);
    expect(shown()).toBeNull();
    const fresh = addVideo(doc, player, 1);
    expect(shown()).toBeNull();
    fresh.currentTime = 5;
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("reads the new main video after the old one loses its main-video class", async () => {
    const { doc, player, video, report, answers, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    video.classList.remove("html5-main-video");
    const fresh = addVideo(doc, player, 1);
    expect(shown()).toBeNull();
    fresh.currentTime = 5;
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("ignores the timing entry of its own track request after the player switches tracks", async () => {
    const { report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    answers[0]();
    await settle();
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(fetched).toHaveLength(2);
    // The entry of the first track request arrives late.
    report(fetched[0], "fetch");
    expect(fetched).toHaveLength(2);
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("does not request a failed track again for the timing entry of its own request", async () => {
    const { report, answers, fetched, active } = setup();
    report(REQUEST);
    answers[0](new Response("", { status: 403 }));
    await settle();
    report(fetched[0], "fetch");
    expect(fetched).toHaveLength(1);
    expect(active()).toBe(false);
    // A new request of the player loads the track again.
    report(REQUEST);
    expect(fetched).toHaveLength(2);
  });

  it("translates a line again when the track comes back with other text at that place", async () => {
    const { report, answers, targets, setBody, shown, video } = setup();
    setBody(json3([["Hello.", 1000], ["World.", 3000]]));
    report(REQUEST);
    answers[0]();
    await settle();
    report(REQUEST.replace("lang=en", "lang=ja"));
    answers[1]();
    await settle();
    // The same track again, with a changed first line and a new line before the second.
    setBody(json3([["Hi.", 1000], ["New.", 2000], ["World.", 3000]]));
    report(REQUEST);
    answers[2]();
    await settle();
    expect(targets).toHaveLength(3);
    video.currentTime = 1.5;
    expect(shown()).toBe("zh-TW:Hi.");
    video.currentTime = 2.5;
    expect(shown()).toBe("zh-TW:New.");
    video.currentTime = 3.5;
    expect(shown()).toBe("zh-TW:World.");
  });

  it("sends each distinct line of a track once and shows its translation at every place", async () => {
    const { report, answers, setAnswer, setBody, shown, video } = setup();
    const sent: string[][] = [];
    setAnswer((lines, target) => (sent.push(lines), prefixed(lines, target)));
    setBody(json3([["La la.", 1000], ["Verse.", 3000], ["La la.", 5000], ["La la.", 7000]]));
    report(REQUEST);
    answers[0]();
    await settle();
    expect(sent).toEqual([["La la.", "Verse."]]);
    for (const [time, line] of [[1.5, "La la."], [3.5, "Verse."], [5.5, "La la."], [7.5, "La la."]] as const) {
      video.currentTime = time;
      expect(shown()).toBe(`zh-TW:${line}`);
    }
  });

  it("reuses a cached line that moved to another place in the track", async () => {
    const { report, answers, targets, setAnswer, setBody, shown, video } = setup();
    const sent: string[][] = [];
    setAnswer((lines, target) => (sent.push(lines), prefixed(lines, target)));
    setBody(json3([["Hello.", 1000], ["World.", 3000]]));
    report(REQUEST);
    answers[0]();
    await settle();
    report(REQUEST.replace("lang=en", "lang=ja"));
    answers[1]();
    await settle();
    setBody(json3([["New.", 1000], ["Hello.", 2000], ["World.", 3000]]));
    report(REQUEST);
    answers[2]();
    await settle();
    expect(targets).toHaveLength(3);
    expect(sent[2]).toEqual(["New."]);
    video.currentTime = 2.5;
    expect(shown()).toBe("zh-TW:Hello.");
  });

  it("ignores a late timing entry of its own request after the user leaves the video and comes back", async () => {
    const { doc, report, answers, fetched, active, shown } = setup();
    const go = (path: string) => {
      doc.defaultView!.history.pushState({}, "", path);
      doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    };
    report(REQUEST);
    expect(fetched).toHaveLength(1);
    go("/watch?v=otherVideo1");
    go(`/watch?v=${VIDEO}`);
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(fetched).toHaveLength(2);
    // The entry of the request from the first visit arrives now.
    report(fetched[0], "fetch");
    expect(fetched).toHaveLength(2);
    answers[0]();
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("keeps a caption request of a new video that comes before yt-navigate-finish", async () => {
    const { doc, report, answers, fetched, shown } = setup();
    const other = "otherVideo1";
    doc.defaultView!.history.pushState({}, "", `/watch?v=${other}`);
    report(REQUEST.replace(VIDEO, other));
    expect(fetched).toHaveLength(1);
    expect(fetched[0]).toContain(`v=${other}`);
    doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    answers[0]();
    await settle();
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("loads a track again after an empty answer, for a new player request", async () => {
    const { report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    answers[0](new Response(`{"events":[]}`));
    await settle();
    expect(active()).toBe(false);
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    expect(fetched).toHaveLength(2);
    // A second player request while the load runs starts no other fetch.
    report(REQUEST.replace("TOKEN", "TOKEN3"));
    expect(fetched).toHaveLength(2);
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("loads a track again after an empty answer, when the user turns the script off and on", async () => {
    const { app, report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    answers[0](new Response(`{"events":[]}`));
    await settle();
    app.change({ enabled: false });
    app.change({ enabled: true });
    expect(fetched).toHaveLength(2);
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("gives up a stalled track load, and loads the track again for a later player request", async () => {
    const { report, answers, fetched, active, shown } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    expect(fetched).toHaveLength(1);
    vi.advanceTimersByTime(TRACK_TIMEOUT_MS);
    await settle();
    expect(fetched).toHaveLength(1);
    report(REQUEST.replace("TOKEN", "TOKEN3"));
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("pot=TOKEN3");
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("tries the newest player request of a track once after its download fails", async () => {
    const { report, answers, fetched, active, shown } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    // The player asks again with fresh tokens while the first load still runs.
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    report(REQUEST.replace("TOKEN", "TOKEN3"));
    expect(fetched).toHaveLength(1);
    answers[0](new Response("", { status: 403 }));
    await settle();
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("pot=TOKEN3");
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("keeps the newer URL when the player repeats the URL of the running download", async () => {
    const { report, answers, fetched, active, shown } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    report(REQUEST);
    expect(fetched).toHaveLength(1);
    answers[0](new Response("", { status: 403 }));
    await settle();
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("pot=TOKEN2");
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("tries the newest player request once after an answer with no sentences", async () => {
    const { report, answers, fetched, setBody, active, shown } = setup();
    report(REQUEST);
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    answers[0](new Response(`{"events":[]}`));
    await settle();
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("pot=TOKEN2");
    answers[1]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
    // The retry tries no other URL, also when it has no sentences.
    setBody(`{"events":[]}`);
    report(REQUEST.replace("lang=en", "lang=ja"));
    report(REQUEST.replace("lang=en", "lang=ja").replace("TOKEN", "TOKEN3"));
    answers[2]();
    await settle();
    expect(fetched).toHaveLength(4);
    expect(fetched[3]).toContain("pot=TOKEN3");
    report(REQUEST.replace("lang=en", "lang=ja").replace("TOKEN", "TOKEN4"));
    answers[3]();
    await settle();
    expect(fetched).toHaveLength(4);
    expect(active()).toBe(false);
  });

  it("tries a newer URL only once, also after a timeout", async () => {
    const { report, fetched, active } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    vi.advanceTimersByTime(TRACK_TIMEOUT_MS);
    await settle();
    expect(fetched).toHaveLength(2);
    expect(fetched[1]).toContain("pot=TOKEN2");
    report(REQUEST.replace("TOKEN", "TOKEN3"));
    vi.advanceTimersByTime(TRACK_TIMEOUT_MS);
    await settle();
    expect(fetched).toHaveLength(2);
    expect(active()).toBe(false);
  });

  it("loads a stalled track again when the user turns the script off and on after the timeout", async () => {
    const { app, report, fetched } = setup();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    vi.advanceTimersByTime(TRACK_TIMEOUT_MS);
    await settle();
    app.change({ enabled: false });
    app.change({ enabled: true });
    expect(fetched).toHaveLength(2);
  });

  it("aborts the track load when the user leaves the video or the player switches tracks", async () => {
    const { doc, report, signals } = setup();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    report(REQUEST);
    report(REQUEST.replace("lang=en", "lang=ja"));
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    doc.defaultView!.history.pushState({}, "", "/watch?v=otherVideo1");
    doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    expect(signals[1].aborted).toBe(true);
    await settle();
    // A cancelled load is no failure.
    expect(warn).not.toHaveBeenCalled();
  });

  it("keeps a newer load of a track when an older load of the same track fails late", async () => {
    const { report, answers, fetched, active, shown } = setup();
    report(REQUEST);
    report(REQUEST.replace("lang=en", "lang=ja"));
    // Back to the first track before the abort of its first load arrives.
    report(REQUEST.replace("TOKEN", "TOKEN2"));
    expect(fetched).toHaveLength(3);
    await settle();
    // The player asks again; the newer load still owns the track, so no fetch starts.
    report(REQUEST.replace("TOKEN", "TOKEN3"));
    expect(fetched).toHaveLength(3);
    answers[2]();
    await settle();
    expect(active()).toBe(true);
    expect(shown()).toBe(`zh-TW:${SENTENCE}`);
  });

  it("removes the panel and releases the player when the user leaves the video page", () => {
    const { app, doc, player } = setup();
    const removed = vi.spyOn(doc, "removeEventListener");
    expect(player.querySelector(`.${MARKER}-panel`)).not.toBeNull();
    player.remove();
    doc.defaultView!.history.pushState({}, "", "/");
    doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    expect(player.querySelector(`.${MARKER}-panel`)).toBeNull();
    expect(player.querySelector(`.${MARKER}-box`)).toBeNull();
    expect(removed).toHaveBeenCalledWith("mousedown", expect.any(Function), true);
    expect(app["player"]).toBeNull();
    expect(app["video"]).toBeNull();
    expect(app["panel"]).toBeNull();
    expect(app["overlay"]).toBeNull();
  });

  it("runs no frame loop outside a video page, and starts it on a video page", () => {
    const { doc, frame, frameCount } = setup();
    // Leave the watch page.
    doc.defaultView!.history.pushState({}, "", "/");
    doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    frame();
    const stopped = frameCount();
    frame();
    expect(frameCount()).toBe(stopped);
    doc.defaultView!.history.pushState({}, "", `/watch?v=${VIDEO}`);
    doc.dispatchEvent(new doc.defaultView!.Event("yt-navigate-finish"));
    expect(frameCount()).toBe(stopped + 1);
    frame();
    expect(frameCount()).toBe(stopped + 2);
  });
});
