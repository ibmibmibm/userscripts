import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { MARKER } from "../src/dom";
import { TimedTranslation } from "../src/main";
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
  let report: (url: string) => void = () => {};
  vi.stubGlobal(
    "PerformanceObserver",
    class {
      constructor(callback: (list: { getEntries(): { name: string }[] }) => void) {
        report = (name) => callback({ getEntries: () => [{ name }] });
      }
      observe() {}
    },
  );
  let next: FrameRequestCallback = () => {};
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    next = callback;
    return 0;
  });
  const answers: ((response?: Response) => void)[] = [];
  const fetched: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    fetched.push(url);
    return new Promise((resolve) => answers.push((response = new Response(BODY)) => resolve(response)));
  });
  const targets: string[] = [];
  let answer = prefixed;
  const translator: Translator = {
    async translate(lines, target) {
      targets.push(target);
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
  return { app, player, video, report, answers, fetched, targets, hold, setAnswer, frame, shown, active };
}

describe("TimedTranslation", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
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
});
