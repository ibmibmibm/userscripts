# YouTube timed translation

A userscript for YouTube watch pages. YouTube's auto-translated subtitles cut and merge the original captions in a
different way, so the translated lines show at the wrong moments. This script reads the word timing of the caption
track that the player loads, joins the words into sentences, translates each sentence, and shows the translation from
the first word of the sentence to its last word.

## Install

1. Install a userscript manager such as Tampermonkey or Violentmonkey.
2. Open https://github.com/ibmibmibm/userscripts/raw/main/dist/youtube-timed-translation.user.js and accept the install.
   Allow the cross-origin requests to `translate.googleapis.com` when the manager asks.

## Use

1. Open a video. If the player does not load captions within 3 seconds, the script presses the CC button. Choose the
   caption track with the CC menu as usual. The script translates the track that the player loads, so the subtitles
   follow the audio track that you hear. A YouTube translation chosen in the CC menu is ignored, because the script
   loads the original language.
2. The translation shows at the bottom of the player, with the original sentence in smaller text below it. Until the
   translation of a sentence arrives, the original sentence shows alone. YouTube's own caption box is hidden while the
   script shows its box.
3. To change the configuration, click the translate button in the player's control bar, next to the settings
   button. The userscript manager menu item "Timed translation configuration" opens the same panel. Each change
   applies at once and stays for the next visit.
   - Translation: turns the script on or off. The button is dimmed while the script is off.
   - Original line: shows or hides the original sentence.
   - Language: the target language. The default is `zh-TW`. Choose "Other…" to type a language tag, for example
     `uk`, `pt-BR`, or `zh-Hant-TW`. The script takes the tags that the browser's `Intl.getCanonicalLocales` accepts
     (Unicode BCP 47 locale identifiers) and whose language code has two or three letters: a language, then an
     optional script, region, variants, extensions, and private use part. This is a subset of BCP 47: a tag with an
     extended language subtag, such as `zh-yue`, or a grandfathered tag, such as `i-klingon`, is refused; type the
     language code alone, such as `yue`, instead. The script sends the tag as you type it. A valid tag is not always a language that Google Translate supports. When Google Translate refuses
     the tag, the original lines stay on screen.
   - Font: the font of the subtitles. Choose "Other…" to type the name of any font installed on your computer.
   - Text size: from 50% to 200% of the normal size. "Reset font" sets the default font and 100%.

   Press Escape or click outside the panel to close it. Escape works also when the focus is outside the panel. When
   the focus was inside the panel, it goes back to where it was before the panel opened.

## How it works

The script runs on every `www.youtube.com` page, because YouTube moves between pages without a page load, and acts on
video pages only: `/watch?v=<id>` and `/live/<id>`, where live streams and their archives open. It follows
`yt-navigate-finish` and resets its state for each video ID. A caption request that comes before
`yt-navigate-finish` is compared with the video ID of the page URL, which already names the new video.

YouTube answers a plain request for a caption track with an empty body, because the request needs a proof token
(`pot`). The player's own request carries the token, so the script watches the timedtext requests with a
`PerformanceObserver` and fetches the player's URL again with `fmt=json3` and without `tlang`. A request whose `v`
parameter is not the current video, for example the captions of an ad, is ignored. Some live streams load a track in segments, with an `sq` parameter in each request.
The script cannot follow the segments yet, so after the first segment request it drops its track and leaves the
captions of that video to YouTube. A track download that has no full
answer after 15 s fails, so that the next request of the player loads the track again. When the player requested
the same track again while the download ran, a failed download tries the newest of those URLs once. Leaving the video or switching
tracks cancels the download.

A word starts at `tStartMs + tOffsetMs` and ends at the start of the next word, or 1.2 s after its own start at the
latest. A sentence ends at end punctuation, at a silence longer than 0.8 s, or at 20 words. A manual track has no word
timing, so each caption event counts as one word.

The sentences go to the free Google Translate endpoint in batches of up to 100 lines, one sentence for each line.
Google splits the text into segments and returns the source text of each segment next to its translation. A
translation counts only for a line whose segments hold its own source text and no newline inside, so a sentence that
Google joins with the next line is never shown at the wrong time. If an answer matches only some lines, the other
lines are translated again as one batch; if it matches none, each half of the batch is translated again, down to
single sentences. These make at most 16 extra requests for each batch; a sentence that gets no translation within them
fails. A failed request is tried
again once, then the original text stays until the next translation of the track, for example after a language change
or after the script is turned off and on again. The successful translations stay in memory for the 20 most recently
used combinations of video, track, and target language. The translation step sits behind the `Translator` interface in `src/translate.ts`, so another
translator (Gemini, for example) can replace it.

The page enforces Trusted Types, so the script builds its box with `createElement` and `textContent`.

## Develop

Run `npm test` and `node build.mjs youtube-timed-translation` from the repository root. The fixture
`test/fixtures/asr-en.json` holds the first events of the English track of video `omuJpoV-Ko4`, captured on
2026-10-17. Bump `@version` in `header.txt` before a release.
