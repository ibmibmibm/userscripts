import { el, statusRegion } from "../../../lib/dom";
import { diffWork, isEmpty, type WorkDiff } from "./diff";
import { mapCredits, relLabel, workKind, type SeedRel, type SkippedCredit, type TargetType, type WorkKind } from "./mapping";
import { applyPicks, chooseMatch, pickKey, type Pick } from "./match";
import { MbNotFound, parseWorkRef } from "./musicbrainz";
import { displayTitle } from "./normalize";
import { createPickCell, type LookupState, type PickCell } from "./pick-cell";
import { buildCreateUrl, buildEditUrl, fitUrl, MAX_URL } from "./seed";
import { matchKey, type MatchStore } from "./store";
import type { EntityHit, MbWork, WorkHit, WorkInfo } from "./types";

export const MARKER = "jasrac-minc-mb";

export interface UiDeps {
  version: string;
  /** Searches the artists or labels for a credit name. `signal` aborts when the panel goes away. */
  searchEntities: (type: TargetType, name: string, signal?: AbortSignal) => Promise<EntityHit[]>;
  /** The chosen matches and the MusicBrainz recent list. */
  matches: MatchStore;
  /** `signal` aborts when the panel no longer needs the search, so a queued request can be skipped. */
  searchByIswc: (iswc: string, signal?: AbortSignal) => Promise<WorkHit[]>;
  searchByTitle: (title: string, signal?: AbortSignal) => Promise<WorkHit[]>;
  /** `signal` aborts when the panel no longer needs the work, so a queued request can be skipped. */
  lookupWork: (mbid: string, signal?: AbortSignal) => Promise<MbWork>;
  /** Opens the URL in a new tab. Returns null only when the browser blocked the popup. */
  open: (url: string) => Window | null;
}

type SearchKind = "iswc" | "title";

interface State {
  seeds: SeedRel[];
  skipped: SkippedCredit[];
  kind: WorkKind;
  hits: WorkHit[];
  /** The search that found `hits`: title results go stale when the title changes. */
  hitsKind: SearchKind | null;
  target: string | null;
  work: MbWork | null;
  diff: WorkDiff | null;
  seq: number;
  /** The page changed and the work is not read again yet. */
  pageChanged: boolean;
  /** The running search; aborted once it is obsolete. */
  search: AbortController | null;
  searchKind: SearchKind | null;
  /** The status shows a message of a title search. */
  titleStatus: boolean;
  /** Aborts the running lookup once it is obsolete. */
  lookup: AbortController | null;
}

const PANEL_STYLE = "margin:8px 0;padding:8px;border:1px solid #999;background:#f7f7ff;color:#000;font-size:13px;line-height:1.5";

export interface Panel {
  element: HTMLElement;
  /**
   * Shows a new reading of the same work (same codes and ISWC), for example after the host loaded the
   * credits. The relationships, the summary and the diff are worked out again; the selected
   * MusicBrainz work, the ISWC search results and the loaded work are kept. When the title changes,
   * a running title search is aborted and the title search results are cleared.
   */
  update: (info: WorkInfo) => void;
  /**
   * Marks that the page changed and the work is being read again. Until it is cleared, Create and
   * Update are disabled, so that they cannot open a form with the old work.
   */
  setPageChanged: (changed: boolean) => void;
}

/**
 * Builds the panel and puts it on the page. Aborting `dispose` retires the panel: its running or
 * queued lookup or search is aborted, so it gives up its place in the request queue, and it starts no new one.
 */
export function enhancePage(doc: Document, initial: WorkInfo, deps: UiDeps, dispose?: AbortSignal): Panel {
  let info = initial;
  const state: State = {
    seeds: [],
    skipped: [],
    kind: workKind(info.credits),
    hits: [],
    hitsKind: null,
    target: null,
    work: null,
    diff: null,
    seq: 0,
    pageChanged: false,
    search: null,
    searchKind: null,
    titleStatus: false,
    lookup: null,
  };

  const panel = el(doc, "div", `${MARKER}-panel`);
  panel.classList.add(MARKER);
  panel.style.cssText = PANEL_STYLE;

  const heading = el(doc, "div", `${MARKER}-heading`, `MusicBrainz (${deps.version})`);
  heading.style.fontWeight = "bold";

  const summary = el(doc, "div", `${MARKER}-summary`);
  const relsTable = el(doc, "table", `${MARKER}-rels`);
  const thead = el(doc, "thead");
  const hr = el(doc, "tr");
  for (const h of ["Relationship", "Target", "From", "MusicBrainz"]) hr.appendChild(el(doc, "th", "", h));
  thead.appendChild(hr);
  const tbody = el(doc, "tbody");
  relsTable.append(thead, tbody);
  const skippedLine = el(doc, "div", `${MARKER}-skipped`);

  // The entity search of each credit name, by matchKey: a name is searched once per panel. A choice
  // belongs to one relationship, by pickKey, so two roles with the same name can name two entities. The
  // user's choices stay while the page updates the credits.
  const entityLookups = new Map<string, LookupState>();
  const entityAborts = new Map<string, AbortController>();
  const manualPicks = new Map<string, Pick>();
  const touched = new Set<string>();
  let cells: { key: string; name: string; type: TargetType; target: string; cell: PickCell }[] = [];

  /** The pick of each relationship: the user's choice, else chooseMatch. A cache hit is marked as used once. */
  const currentPicks = (): Map<string, Pick> => {
    const picks = new Map<string, Pick>();
    for (const s of state.seeds) {
      const key = pickKey(s);
      if (picks.has(key)) continue;
      const manual = manualPicks.get(key);
      if (manual) {
        picks.set(key, manual);
        continue;
      }
      const name = matchKey(s.targetType, s.target);
      const lookup = entityLookups.get(name);
      const pick = chooseMatch({
        type: s.targetType,
        linkType: s.linkType,
        target: s.target,
        work: state.work,
        cached: deps.matches.get(name),
        hits: Array.isArray(lookup) ? lookup : null,
        recent: deps.matches.recent(s.targetType),
      });
      if (pick.source === "cache" && !touched.has(name)) {
        touched.add(name);
        deps.matches.touch(name);
      }
      picks.set(key, pick);
    }
    return picks;
  };

  const pickedSeeds = () => applyPicks(state.seeds, shownPicks);
  // The picks that the cells show. A click seeds these; when the cache changed them in another tab, the
  // click shows the new picks and opens nothing.
  let shownPicks = new Map<string, Pick>();

  const samePicks = (a: Map<string, Pick>, b: Map<string, Pick>) =>
    a.size === b.size && [...a].every(([k, p]) => b.has(k) && b.get(k)!.mbid === p.mbid);

  /** Shows the picks in every cell and works out the diff again when a work is loaded. */
  const renderPicks = (): Map<string, Pick> => {
    const picks = currentPicks();
    shownPicks = picks;
    for (const c of cells) {
      c.cell.render({
        type: c.type,
        target: c.target,
        lookup: entityLookups.get(c.name) ?? "loading",
        pick: picks.get(c.key)!,
        recent: deps.matches.recent(c.type),
      });
    }
    if (!state.work) return picks;
    const before = JSON.stringify(state.diff);
    state.diff = diffWork(info, applyPicks(state.seeds, picks), state.kind, state.work);
    if (JSON.stringify(state.diff) !== before) renderDiff();
    return picks;
  };

  // Credit searches run one after the other, so a search that the user starts waits behind one of them
  // at most in the shared request queue.
  let lookupChain: Promise<void> = Promise.resolve();

  /** Searches a credit name. A result for a retired or removed panel is dropped. */
  const startEntityLookup = (name: string, type: TargetType, target: string) => {
    if (dispose?.aborted) return;
    entityAborts.get(name)?.abort();
    const ctl = new AbortController();
    entityAborts.set(name, ctl);
    entityLookups.set(name, "loading");
    renderPicks();
    lookupChain = lookupChain.then(() => {
      if (ctl.signal.aborted) return;
      return deps.searchEntities(type, target, ctl.signal).then(
        (hits) => {
          if (ctl.signal.aborted || !panel.isConnected) return;
          entityLookups.set(name, hits);
          renderPicks();
        },
        () => {
          // An aborted search was abandoned on purpose, so it shows no error.
          if (ctl.signal.aborted || !panel.isConnected) return;
          entityLookups.set(name, "failed");
          renderPicks();
        },
      );
    });
  };

  /** Starts the search of each credit name that has none yet. */
  const ensureEntityLookups = () => {
    for (const s of state.seeds) {
      const name = matchKey(s.targetType, s.target);
      if (!entityLookups.has(name)) startEntityLookup(name, s.targetType, s.target);
    }
  };

  /** The user's choice for one relationship. It goes to the cache at once, as a suggestion for the name. */
  const choosePick = (key: string, name: string, target: string, mbid: string | null, entityName: string) => {
    manualPicks.set(key, mbid ? { mbid, name: entityName, source: "manual" } : { mbid: null, name: target, source: "manual" });
    deps.matches.put(name, mbid, mbid ? entityName : target);
    clearFallback();
    renderPicks();
  };

  /**
   * Opening a URL confirms the matches from the search that it seeds, so they go to the cache. A match
   * from the selected work stays with that work, and a relationship that the URL leaves out saves nothing.
   */
  const rememberPicks = (picks: Map<string, Pick>, exported: SeedRel[]) => {
    const rel = (linkType: string, attributes: string[], mbid: string) => `${linkType}|${[...attributes].sort().join(" ")}|${mbid}`;
    const sent = new Set(exported.filter((e) => e.mbid).map((e) => rel(e.linkType, e.attributes, e.mbid!)));
    for (const s of state.seeds) {
      const p = picks.get(pickKey(s));
      if (!p?.mbid || (p.source !== "exact" && p.source !== "recent")) continue;
      if (sent.has(rel(s.linkType, s.attributes, p.mbid))) deps.matches.put(matchKey(s.targetType, s.target), p.mbid, p.name);
    }
  };

  /** Works out the relationships from the credits of `info` and shows them with the summary. */
  const renderInfo = () => {
    const { rels, skipped } = mapCredits(info.credits);
    state.seeds = rels;
    state.skipped = skipped;
    state.kind = workKind(info.credits);
    const ids = [info.jasracCode && `JASRAC ${info.jasracCode}`, info.nextoneCode && `NexTone ${info.nextoneCode}`, info.iswc && `ISWC ${info.iswc}`]
      .filter((s): s is string => !!s)
      .join(" / ");
    summary.textContent = `${displayTitle(info.title)}${ids ? ` (${ids})` : ""} — ${state.kind}`;
    tbody.textContent = "";
    cells = [];
    for (const r of state.seeds) {
      const tr = el(doc, "tr");
      tr.appendChild(el(doc, "td", "", r.label));
      tr.appendChild(el(doc, "td", "", r.target));
      tr.appendChild(el(doc, "td", "", r.from.map((c) => `${c.source} ${c.role} ${c.name}`).join(", ")));
      const key = pickKey(r);
      const name = matchKey(r.targetType, r.target);
      const cell = createPickCell(
        doc,
        (mbid, entityName) => choosePick(key, name, r.target, mbid, entityName),
        () => startEntityLookup(name, r.targetType, r.target),
      );
      tr.appendChild(cell.element);
      cells.push({ key, name, type: r.targetType, target: r.target, cell });
      tbody.appendChild(tr);
    }
    renderPicks();
    skippedLine.textContent =
      state.skipped.length > 0
        ? `Skipped: ${state.skipped.map((s) => `${s.credit.role} ${s.credit.name} (${s.reason})`).join("; ")}`
        : "";
  };
  renderInfo();

  const targetRow = el(doc, "div", `${MARKER}-target`);
  const refLabel = el(doc, "label", `${MARKER}-ref-label`, "MusicBrainz work ");
  const ref = el(doc, "input", `${MARKER}-ref`);
  ref.type = "text";
  ref.placeholder = "MusicBrainz work URL or MBID";
  ref.style.width = "24em";
  const searchIswc = el(doc, "button", `${MARKER}-search-iswc`, "Search by ISWC");
  searchIswc.type = "button";
  const search = el(doc, "button", `${MARKER}-search`, "Search by title");
  search.type = "button";
  refLabel.appendChild(ref);
  // Messages about the lookup and the search. A Retry button goes right after it, outside the live region.
  const status = statusRegion(doc, `${MARKER}-status`);
  status.style.marginLeft = "8px";
  let retryButton: HTMLButtonElement | null = null;
  targetRow.append(refLabel, " ");
  if (info.iswc) targetRow.append(searchIswc, " ");
  targetRow.append(search, status);

  const picker = el(doc, "div", `${MARKER}-picker`);
  const diffBox = el(doc, "div", `${MARKER}-diff`);
  const actions = el(doc, "div", `${MARKER}-actions`);
  const create = el(doc, "button", `${MARKER}-create`, "Create work in MusicBrainz");
  create.type = "button";
  const update = el(doc, "button", `${MARKER}-update`, "Update");
  update.type = "button";
  update.disabled = true;
  const pageChangedLine = statusRegion(doc, `${MARKER}-page-changed`);
  pageChangedLine.style.marginLeft = "8px";
  actions.append(create, " ", update, pageChangedLine);
  const notice = el(doc, "div", `${MARKER}-notice`);
  // The link offered when the browser blocked the popup. It holds the URL of that click, so it is
  // removed once the work on the page or the selected MusicBrainz work changes.
  let fallbackLink: HTMLAnchorElement | null = null;
  const clearFallback = () => {
    fallbackLink?.remove();
    fallbackLink = null;
  };

  panel.append(heading, summary, relsTable, skippedLine, targetRow, picker, diffBox, actions, notice);

  const setStatus = (msg: string, retry?: () => void) => {
    status.textContent = msg;
    state.titleStatus = false;
    retryButton?.remove();
    retryButton = null;
    if (retry) {
      retryButton = el(doc, "button", `${MARKER}-retry`, "Retry");
      retryButton.type = "button";
      retryButton.style.marginLeft = "4px";
      retryButton.addEventListener("click", retry);
      status.after(retryButton);
    }
  };

  /** Update is enabled when there is something to add and the page is not being read again. */
  const syncUpdate = () => {
    update.disabled = state.pageChanged || !state.work || !state.diff || isEmpty(state.diff);
  };

  /** Rebuilds the preview of the selected work and its changes. Call it only when they change. */
  const renderDiff = () => {
    diffBox.textContent = "";
    update.textContent = "Update";
    syncUpdate();
    const d = state.diff;
    if (!d || !state.work) return;
    update.textContent = `Update "${state.work.title}"`;
    if (isEmpty(d)) {
      diffBox.appendChild(el(doc, "div", "", "Nothing to add"));
    } else {
      const lines: string[] = [];
      if (d.iswc) lines.push(`ISWC ${d.iswc}`);
      if (d.jasracCode) lines.push(`JASRAC ID ${d.jasracCode}`);
      if (d.nextoneCode) lines.push(`NexTone ID ${d.nextoneCode}`);
      if (d.typeId !== null) lines.push("type Song");
      for (const r of d.rels) lines.push(`${r.label}: ${r.target}`);
      diffBox.appendChild(el(doc, "div", "", "Will add:"));
      const ul = el(doc, "ul");
      for (const l of lines) ul.appendChild(el(doc, "li", "", l));
      diffBox.appendChild(ul);
    }
    if (d.mismatches.length > 0) {
      // Same type and name, other attributes: left for the user to decide, never seeded as a duplicate.
      const box = el(doc, "div", `${MARKER}-mismatch`);
      box.appendChild(el(doc, "div", "", "Not added, MusicBrainz has these with other attributes (check by hand):"));
      const ul = el(doc, "ul");
      for (const m of d.mismatches) {
        const has = [...new Set(m.existing.map((r) => relLabel(r.linkTypeId, [...r.attributes, ...r.attributeIds])))].join(", ");
        ul.appendChild(el(doc, "li", "", `${m.seed.label}: ${m.seed.target} (MusicBrainz has ${has})`));
      }
      box.appendChild(ul);
      diffBox.appendChild(box);
    }
    if (d.ambiguous.length > 0) {
      // The work links several entities under this name: nothing is added until one is chosen in its row.
      const box = el(doc, "div", `${MARKER}-ambiguous`);
      box.appendChild(el(doc, "div", "", "Not added, the work has several MusicBrainz entities with this name (choose one in the MusicBrainz column):"));
      const ul = el(doc, "ul");
      for (const m of d.ambiguous) ul.appendChild(el(doc, "li", "", `${m.seed.label}: ${m.seed.target} (${m.existing.map((r) => r.name).join(", ")})`));
      box.appendChild(ul);
      diffBox.appendChild(box);
    }
  };

  const renderPicker = () => {
    picker.textContent = "";
    for (const h of state.hits) {
      // The link sits next to the label, not inside it, so choosing the result and opening the link
      // stay separate actions.
      const row = el(doc, "div", `${MARKER}-hit`);
      const label = el(doc, "label");
      const radio = el(doc, "input");
      radio.type = "radio";
      radio.name = `${MARKER}-hit`;
      radio.value = h.mbid;
      radio.checked = h.mbid === state.target;
      radio.addEventListener("change", () => {
        if (radio.checked) {
          ref.value = "";
          setTarget(h.mbid);
        }
      });
      const link = el(doc, "a");
      link.href = `https://musicbrainz.org/work/${h.mbid}`;
      link.target = "_blank";
      link.textContent = h.mbid.slice(0, 8);
      const desc = [h.title, h.type, h.disambiguation, h.writers, h.iswcs.join(", ")].filter((s) => s).join(" · ");
      label.append(radio, " ", desc);
      row.append(label, " ", link);
      picker.appendChild(row);
    }
  };

  /** Marks the result of the selected target. The rows stay in place, so a focused radio keeps its focus. */
  const syncPicker = () => {
    for (const radio of picker.querySelectorAll<HTMLInputElement>(`input[name="${MARKER}-hit"]`)) {
      radio.checked = radio.value === state.target;
    }
  };

  const cancelLookup = () => {
    state.lookup?.abort();
    state.lookup = null;
  };

  // A result for a panel that the host page removed is dropped, so it starts no further request.
  // A lookup that a newer one replaces is aborted, so it gives up its place in the request queue,
  // and a request that already started is cancelled.
  const runLookup = () => {
    const mbid = state.target;
    if (!mbid || dispose?.aborted) return;
    cancelLookup();
    const seq = ++state.seq;
    const lookup = new AbortController();
    state.lookup = lookup;
    state.work = null;
    state.diff = null;
    renderDiff();
    setStatus("Loading work…");
    deps.lookupWork(mbid, lookup.signal).then(
      (work) => {
        if (seq !== state.seq || !panel.isConnected) return;
        state.work = work;
        state.diff = diffWork(info, pickedSeeds(), state.kind, work);
        setStatus("");
        renderDiff();
        renderPicks();
      },
      (err: unknown) => {
        // A cancelled lookup was abandoned on purpose, so its abort error is not shown.
        if (lookup.signal.aborted || seq !== state.seq || !panel.isConnected) return;
        if (err instanceof MbNotFound) setStatus("Work not found");
        else setStatus(err instanceof Error ? err.message : String(err), runLookup);
      },
    );
  };

  const cancelSearch = () => {
    state.search?.abort();
    state.search = null;
    state.searchKind = null;
  };

  dispose?.addEventListener(
    "abort",
    () => {
      cancelLookup();
      cancelSearch();
      for (const ctl of entityAborts.values()) ctl.abort();
    },
    { once: true },
  );

  // A new target replaces a running search: the search is aborted and its result is dropped.
  const setTarget = (mbid: string | null) => {
    clearFallback();
    cancelSearch();
    cancelLookup();
    state.target = mbid;
    state.seq++;
    state.work = null;
    state.diff = null;
    syncPicker();
    renderDiff();
    renderPicks();
    if (mbid) runLookup();
    else setStatus("");
  };

  ref.addEventListener("input", () => {
    const text = ref.value.trim();
    if (text === "") {
      setTarget(null);
      return;
    }
    const mbid = parseWorkRef(text);
    if (!mbid) {
      setTarget(null);
      setStatus("Not a MusicBrainz work URL or MBID");
      return;
    }
    setTarget(mbid);
  });

  const runSearch = (kind: SearchKind) => {
    if (state.search || dispose?.aborted) return;
    const search = new AbortController();
    state.search = search;
    state.searchKind = kind;
    const setSearchStatus = (msg: string, retry?: () => void) => {
      setStatus(msg, retry);
      state.titleStatus = kind === "title";
    };
    setSearchStatus(kind === "iswc" ? "Searching MusicBrainz by ISWC…" : "Searching MusicBrainz by title…");
    const p =
      kind === "iswc"
        ? deps.searchByIswc(info.iswc!, search.signal)
        : deps.searchByTitle(displayTitle(info.title), search.signal);
    p.then(
      (hits) => {
        if (state.search !== search) return;
        state.search = null;
        state.searchKind = null;
        if (!panel.isConnected) return;
        state.hits = hits;
        state.hitsKind = kind;
        if (hits.length === 0) {
          setSearchStatus(kind === "iswc" ? "No work with this ISWC" : "No work with this title");
          renderPicker();
          return;
        }
        setStatus("");
        renderPicker();
        if (kind === "iswc" && hits.length === 1 && ref.value.trim() === "") setTarget(hits[0].mbid);
      },
      (err: unknown) => {
        // A cancelled search was abandoned on purpose, so its abort error is not shown.
        if (state.search !== search) return;
        state.search = null;
        state.searchKind = null;
        if (search.signal.aborted || !panel.isConnected) return;
        setSearchStatus(err instanceof Error ? err.message : String(err), () => runSearch(kind));
      },
    );
  };

  const startSearch = (kind: SearchKind) => {
    if (state.search) return;
    ref.value = "";
    setTarget(null);
    runSearch(kind);
  };
  searchIswc.addEventListener("click", () => startSearch("iswc"));
  search.addEventListener("click", () => startSearch("title"));

  /** Opens the URL; once it opened, or its fallback link is clicked, the picks that it seeds are kept. */
  const openUrl = (build: (note: string) => string, picks: Map<string, Pick>, exported: SeedRel[]) => {
    notice.textContent = "";
    fallbackLink = null;
    const fit = fitUrl(build, info, deps.version);
    if (fit.oversized) {
      notice.textContent =
        `Not opened: the MusicBrainz URL would be ${fit.length} characters, over the ${MAX_URL} limit, ` +
        "even with a short edit note. Too many relationships to seed in one URL; add some of them by hand on MusicBrainz.";
      return;
    }
    const { url, dropped } = fit;
    if (dropped.length > 0) notice.textContent = `Edit note shortened: ${dropped.join(", ")}`;
    const win = deps.open(url);
    if (win !== null) rememberPicks(picks, exported);
    else {
      const a = el(doc, "a", `${MARKER}-link`, "Popup blocked, open this link");
      a.href = url;
      a.target = "_blank";
      a.rel = "noopener";
      a.addEventListener("click", () => rememberPicks(picks, exported), { once: true });
      notice.appendChild(a);
      fallbackLink = a;
    }
  };

  /**
   * True when the picks still are the ones on screen. Otherwise (the cache changed in another tab) the
   * new picks are shown and the click opens nothing, so the user sees them before sending them.
   */
  const picksUnchanged = (): boolean => {
    if (samePicks(currentPicks(), shownPicks)) return true;
    renderPicks();
    clearFallback();
    notice.textContent = "A MusicBrainz choice changed in another tab. Check the MusicBrainz column and click again.";
    return false;
  };

  create.addEventListener("click", () => {
    if (state.pageChanged || !picksUnchanged()) return;
    const picks = shownPicks;
    const seeds = applyPicks(state.seeds, picks);
    openUrl((note) => buildCreateUrl(info, seeds, state.kind, note), picks, seeds);
  });
  update.addEventListener("click", () => {
    if (state.pageChanged || !state.target || !state.diff || !picksUnchanged()) return;
    const picks = shownPicks;
    const mbid = state.target;
    const diff = state.diff;
    openUrl((note) => buildEditUrl(mbid, diff, note), picks, diff.rels);
  });

  if (info.site === "jwid") {
    const base = doc.querySelector(".baseinfo");
    if (base?.parentNode) base.parentNode.insertBefore(panel, base.nextSibling);
    else doc.body.prepend(panel);
  } else {
    const area = doc.querySelector("#jasrac-area");
    if (area?.parentNode) area.parentNode.insertBefore(panel, area);
    else doc.body.prepend(panel);
  }
  ensureEntityLookups();

  /**
   * A title search and its results belong to the title that was searched. When the title changes,
   * a running title search is aborted and its results and messages are cleared. The selected target
   * and the ISWC results stay: an update keeps the ISWC.
   */
  const dropTitleSearch = () => {
    if (state.searchKind === "title") cancelSearch();
    if (state.titleStatus) setStatus("");
    if (state.hitsKind === "title") {
      state.hits = [];
      state.hitsKind = null;
      renderPicker();
    }
  };

  const updateInfo = (next: WorkInfo) => {
    const titleChanged = displayTitle(next.title) !== displayTitle(info.title);
    info = next;
    clearFallback();
    if (titleChanged) dropTitleSearch();
    // renderInfo works out the diff again through renderPicks.
    renderInfo();
    ensureEntityLookups();
  };

  const setPageChanged = (changed: boolean) => {
    if (state.pageChanged === changed) return;
    state.pageChanged = changed;
    if (changed) clearFallback();
    create.disabled = changed;
    pageChangedLine.textContent = changed ? "Page changed, reading again…" : "";
    syncUpdate();
  };

  return { element: panel, update: updateInfo, setPageChanged };
}
