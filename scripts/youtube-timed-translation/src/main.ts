import { timeoutSignal } from "../../../lib/timeout-signal";
import { LruCache } from "./cache";
import { isSegmentRequest, observeCaptionRequests, originalTrackUrl, trackKey, videoIdFromUrl } from "./captions";
import { gmPostForm } from "./fetch";
import { parseWords, type Json3 } from "./json3";
import { mountOverlay, type Overlay } from "./overlay";
import { mountPanel, type Panel } from "./panel";
import { activeIndex, linesFor, toSentences, type Sentence } from "./sentences";
import { installMenu, loadSettings, saveSettings, type Settings, type Store } from "./settings";
import { googleTranslator, translateAll, type Translator } from "./translate";

declare function GM_getValue<T>(key: string, fallback: T): T;
declare function GM_setValue(key: string, value: unknown): void;
declare function GM_registerMenuCommand(label: string, onClick: () => void): unknown;

/** Without a caption request this long after a video opens, the script turns on the player's captions. */
const CAPTION_WAIT_MS = 3000;
/** The translation cache keeps this many video, track, and target language entries. */
export const CACHE_ENTRIES = 20;
/** The script remembers at most this many of its own track requests whose timing entry has not arrived. */
const OWN_REQUEST_LIMIT = 50;
/** A track download with no full answer after this long fails, so that a later request can load the track again. */
export const TRACK_TIMEOUT_MS = 15000;
/** The player's main video, whose clock the box follows. */
const MAIN_VIDEO = "video.html5-main-video";

interface Track {
  key: string;
  sentences: Sentence[];
  /** The target language of a finished translation with no failed line, or null. */
  target: string | null;
  /** Aborts the download of the track when the user leaves the video or the player switches tracks. */
  controller: AbortController;
  /** The URL of the running download of this track. */
  url: string;
  /**
   * The URL of the last player request for this track, other than url, while it loads, which a
   * failed download tries once.
   */
  newerUrl: string | null;
  /** True for the download that tries newerUrl, which tries no other URL. */
  retry: boolean;
}

export class TimedTranslation {
  private videoId: string | null = null;
  private track: Track | null = null;
  /** The original track URL of the last caption request for this video, so that turning the script on can load it. */
  private lastTrackUrl: string | null = null;
  /**
   * True after the player requested one segment of a track of this video. The script cannot
   * follow the later segments, so it leaves the captions of this video to YouTube.
   */
  private segmented = false;
  /** Changes on every new video or track, so that a late track answer is dropped. */
  private loadToken = 0;
  /**
   * The running translation of the current track and its target language. A new video, track, or
   * translation, or turning the script off, aborts its requests and drops its late answers.
   */
  private translation: { target: string; controller: AbortController } | null = null;
  private overlay: Overlay | null = null;
  private panel: Panel | null = null;
  private player: HTMLElement | null = null;
  /** The video element of the current player, kept while it stays in the page. */
  private video: HTMLVideoElement | null = null;
  private captionTimer: ReturnType<typeof setTimeout> | undefined;
  /** True while the frame loop runs. It runs only on a video page. */
  private framing = false;
  /**
   * The track URLs that the script fetched and whose timing entry has not arrived yet, with their
   * counts. Its own request is not a track change of the player, also when its entry comes late,
   * after the user left the video and came back. They stay over navigation, and the oldest go
   * when there are more than OWN_REQUEST_LIMIT, because some requests never get an entry.
   */
  private readonly ownRequests = new Map<string, number>();
  /**
   * The successful translations for the recently used videos, tracks, and target languages, by
   * the text of the original line, because a reloaded track can change or move its lines. A
   * failed line has no entry, so that the next translation of the track tries it again.
   */
  private readonly cache = new LruCache<Map<string, string>>(CACHE_ENTRIES);

  constructor(
    private readonly doc: Document,
    private readonly settings: Settings,
    private readonly translator: Translator,
    private readonly save: (settings: Settings) => void,
  ) {}

  start(): void {
    observeCaptionRequests((url, initiatorType) => this.onCaptionRequest(url, initiatorType));
    this.doc.addEventListener("yt-navigate-finish", () => this.onNavigate());
    this.onNavigate();
  }

  /** Run tick on every frame until the page is no video page. */
  private startFrames(): void {
    if (this.framing) return;
    this.framing = true;
    const frame = () => {
      // onNavigate releases the player when the page is no video page.
      if (!this.videoId) {
        this.framing = false;
        return;
      }
      this.tick();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  /** Open the configuration panel of the current player. */
  openPanel(): void {
    this.panel?.toggle(true);
  }

  /** Apply and save a change from the configuration panel. */
  change(patch: Partial<Settings>): void {
    Object.assign(this.settings, patch);
    this.save(this.settings);
    if (!("enabled" in patch) && !("target" in patch)) return;
    if (!this.settings.enabled) {
      // Stop the running translation. Turning the script on starts it again.
      this.stopTranslation();
      this.updateActive();
      return;
    }
    // The user may have chosen another track while the script was off, or the last load had no sentences.
    if (this.lastTrackUrl && trackKey(this.lastTrackUrl) !== this.track?.key) {
      this.loadTrack(this.lastTrackUrl);
      return;
    }
    if (!this.track) {
      this.waitForCaptions();
      return;
    }
    this.updateActive();
    // A track that is still loading starts its translation when it arrives. A run into the same
    // language goes on.
    const target = this.settings.target;
    if (this.track.sentences.length > 0 && this.track.target !== target && this.translation?.target !== target) this.translate(this.track);
  }

  /** Abort the requests of the running translation and drop its late answers. */
  private stopTranslation(): void {
    this.translation?.controller.abort();
    this.translation = null;
  }

  /** Hide YouTube's caption box only while the script has sentences to show. */
  private updateActive(): void {
    this.overlay?.setActive(this.settings.enabled && this.track !== null && this.track.sentences.length > 0);
  }

  private onNavigate(): void {
    const id = videoIdFromUrl(this.doc.location.href);
    if (id === this.videoId) return;
    this.videoId = id;
    this.track?.controller.abort();
    this.track = null;
    this.lastTrackUrl = null;
    this.segmented = false;
    this.loadToken += 1;
    this.stopTranslation();
    this.updateActive();
    if (!id) this.releasePlayer();
    if (id) this.startFrames();
    if (id && this.settings.enabled) this.waitForCaptions();
  }

  /** If the player loads no captions by itself, press its CC button so that it does. */
  private waitForCaptions(): void {
    clearTimeout(this.captionTimer);
    const id = this.videoId;
    this.captionTimer = setTimeout(() => {
      if (!this.settings.enabled || this.track || this.segmented || id !== this.videoId) return;
      const button = this.doc.querySelector<HTMLElement>("#movie_player .ytp-subtitles-button");
      if (button && button.offsetParent !== null && button.getAttribute("aria-pressed") === "false") button.click();
    }, CAPTION_WAIT_MS);
  }

  private onCaptionRequest(requestUrl: string, initiatorType: string): void {
    if (initiatorType === "fetch" && this.takeOwnRequest(requestUrl)) return;
    // The player can request the captions of a new video before yt-navigate-finish. The page URL
    // already names that video, so take the navigation now and keep the request.
    this.onNavigate();
    if (!this.videoId) return;
    const url = originalTrackUrl(requestUrl, this.videoId);
    if (!url) return;
    if (this.segmented || isSegmentRequest(requestUrl)) {
      this.leaveToYouTube();
      return;
    }
    this.lastTrackUrl = url;
    if (this.settings.enabled) this.loadTrack(url);
  }

  /**
   * Drop the track of a video whose captions come in segments, and show YouTube's captions until
   * the user leaves the video. A loaded first segment would hide them when the next one plays.
   */
  private leaveToYouTube(): void {
    this.segmented = true;
    this.track?.controller.abort();
    this.track = null;
    this.lastTrackUrl = null;
    this.loadToken += 1;
    this.stopTranslation();
    this.updateActive();
  }

  /** True when url is a request of the script whose timing entry this is, which then counts as seen. */
  private takeOwnRequest(url: string): boolean {
    const count = this.ownRequests.get(url);
    if (count === undefined) return false;
    if (count > 1) this.ownRequests.set(url, count - 1);
    else this.ownRequests.delete(url);
    return true;
  }

  /** Count a track request of the script, and forget the oldest when there are too many. */
  private addOwnRequest(url: string): void {
    this.ownRequests.set(url, (this.ownRequests.get(url) ?? 0) + 1);
    if (this.ownRequests.size > OWN_REQUEST_LIMIT) this.ownRequests.delete(this.ownRequests.keys().next().value!);
  }

  private loadTrack(url: string, retry = false): void {
    const key = trackKey(url);
    // The track is loading or has sentences. A track whose load fails, times out, or has no
    // sentences is not kept, so that a later request loads it again. A new URL can carry a newer
    // proof token, so a failed download, or one with no sentences, tries it.
    if (this.track?.key === key) {
      // A repeat of the running download's URL keeps the newer URL that came before it.
      if (url !== this.track.url) this.track.newerUrl = url;
      return;
    }
    this.track?.controller.abort();
    const track: Track = { key, sentences: [], target: null, controller: new AbortController(), url, newerUrl: null, retry };
    this.track = track;
    this.stopTranslation();
    // YouTube's captions show until the new track has sentences.
    this.updateActive();
    void this.load(url, track, ++this.loadToken);
  }

  private async load(url: string, track: Track, token: number): Promise<void> {
    try {
      this.addOwnRequest(url);
      const signal = timeoutSignal(TRACK_TIMEOUT_MS, track.controller.signal);
      const response = await fetch(url, { credentials: "include", signal });
      const body = await response.text();
      if (token !== this.loadToken) return;
      if (!response.ok || !body) throw new Error(`HTTP ${response.status}, ${body.length} bytes`);
      track.sentences = toSentences(parseWords(JSON.parse(body) as Json3));
    } catch (e) {
      // A newer track or video cancelled this load and owns the state now.
      if (track.controller.signal.aborted) return;
      console.warn("[youtube-timed-translation] caption track failed:", e);
      this.dropTrack(track);
      return;
    }
    if (track.sentences.length === 0) {
      this.dropTrack(track);
      return;
    }
    this.updateActive();
    if (this.settings.enabled) this.translate(track);
  }

  /**
   * Forget a track whose download failed or has no sentences, and try once more with the newest
   * other URL that the player requested for it meanwhile. Only the load that still owns the track
   * clears it, not an older load of the same track.
   */
  private dropTrack(track: Track): void {
    if (this.track === track) {
      this.track = null;
      if (track.newerUrl && !track.retry && this.settings.enabled) {
        this.loadTrack(track.newerUrl, true);
        return;
      }
    }
    this.updateActive();
  }

  /** Show the cached translations of the track, and translate the lines that have none. */
  private translate(track: Track): void {
    this.stopTranslation();
    const target = this.settings.target;
    const cacheKey = `${track.key}|${target}`;
    const saved = this.cache.get(cacheKey) ?? new Map<string, string>();
    track.target = null;
    // The places of each untranslated text. A repeated line (a chorus) is sent only once.
    const missing = new Map<string, number[]>();
    track.sentences.forEach((s, i) => {
      s.translation = saved.get(s.text);
      if (s.translation !== undefined) return;
      const places = missing.get(s.text);
      if (places) places.push(i);
      else missing.set(s.text, [i]);
    });
    if (missing.size === 0) {
      track.target = target;
      return;
    }
    let failed = false;
    const run = { target, controller: new AbortController() };
    this.translation = run;
    const signal = run.controller.signal;
    const texts = [...missing.keys()];
    void translateAll(
      texts,
      target,
      this.translator,
      (start, lines) => {
        lines.forEach((t, j) => {
          if (t === null) {
            failed = true;
            return;
          }
          const text = texts[start + j];
          for (const i of missing.get(text)!) track.sentences[i].translation = t;
          saved.set(text, t);
        });
        if (lines.some((t) => t !== null)) this.cache.set(cacheKey, saved);
      },
      signal,
    ).then(() => {
      if (signal.aborted) return;
      this.translation = null;
      if (!failed) track.target = target;
    });
  }

  private tick(): void {
    this.syncPlayer();
    if (this.player && this.overlay) this.render(this.player, this.overlay);
  }

  /** Mount the box and the panel on a new player, and keep the panel button in the control bar. */
  private syncPlayer(): void {
    const player = this.doc.getElementById("movie_player");
    if (player !== this.player) {
      this.releasePlayer();
      this.player = player;
      if (player) {
        this.overlay = mountOverlay(this.doc, player);
        this.panel = mountPanel(this.doc, player, this.settings, (patch) => this.change(patch));
        this.updateActive();
      }
    }
    this.panel?.ensureButton();
  }

  /** Remove the box and the panel with its document listener, and forget the player and its video. */
  private releasePlayer(): void {
    this.overlay?.destroy();
    this.panel?.destroy();
    this.overlay = null;
    this.panel = null;
    this.player = null;
    this.video = null;
  }

  /** Show the sentence at the current video time. With no sentence to show, it reads no sizes. */
  private render(player: HTMLElement, overlay: Overlay): void {
    overlay.setFont(this.settings.fontFamily, this.settings.fontScale);
    const track = this.track;
    const usable = this.settings.enabled && track !== null && track.sentences.length > 0 && !player.classList.contains("ad-showing");
    // The player can move its video out or give the main-video class to another one; look it up again then.
    const saved = this.video;
    if (usable && !(saved && player.contains(saved) && saved.matches(MAIN_VIDEO))) {
      this.video = player.querySelector<HTMLVideoElement>(MAIN_VIDEO);
    }
    const video = this.video;
    if (!usable || !track || !video) {
      overlay.show(null, "");
      return;
    }
    const sentence = track.sentences[activeIndex(track.sentences, video.currentTime * 1000)];
    // Between sentences the box is hidden, so it needs no layout, which reads the player size.
    if (!sentence) {
      overlay.show(null, "");
      return;
    }
    overlay.layout();
    const { main, original } = linesFor(sentence, this.settings.showOriginal);
    overlay.show(main, original);
  }
}

function start(): void {
  const store: Store = { get: (key, fallback) => GM_getValue(key, fallback), set: (key, value) => GM_setValue(key, value) };
  const settings = loadSettings(store);
  const translator = googleTranslator((url, form, signal) => gmPostForm(url, form, GM_xmlhttpRequest, signal));
  const app = new TimedTranslation(document, settings, translator, (s) => saveSettings(store, s));
  installMenu({ register: GM_registerMenuCommand }, () => app.openPanel());
  app.start();
}

if (typeof window !== "undefined" && typeof document !== "undefined" && window.location.hostname === "www.youtube.com" && window.top === window) {
  start();
}
