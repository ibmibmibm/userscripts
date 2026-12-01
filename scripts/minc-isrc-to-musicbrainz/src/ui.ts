import { el } from "../../../lib/dom";
import { analyze, type Analysis } from "./analyze";
import { buildEditNote, buildMagicIsrcUrl, collectEntries } from "./magicisrc";
import { checkMapping, defaultMapping, type DiscMapping } from "./mapping";
import { mbSearchUrl } from "./musicbrainz";
import { parseProductModal } from "./parser";
import { DETAIL, MODAL, MODAL_BODY, MODAL_OPEN, PANEL, PANEL_CLASS } from "./selectors";
import type { MbReleaseHit, MincRelease } from "./types";

export interface UiDeps {
  version: string;
  /** Searches MusicBrainz. The panel aborts `signal` when it is replaced or goes stale. */
  search: (release: MincRelease, signal: AbortSignal) => Promise<MbReleaseHit[]>;
  open: (url: string) => void;
}

function mediaSummary(hit: MbReleaseHit): string {
  return hit.media.map((m) => `${m.format ?? "?"} ${m.trackCount}`).join(" + ");
}

interface State {
  release: MincRelease;
  analysis: Analysis;
  hit: MbReleaseHit | null;
  mapping: DiscMapping[];
}

interface Panel {
  /** The parsed MINC data the panel was built from, as JSON. */
  key: string;
  stale: boolean;
  /** True while the panel is in the modal body it was built for, and that element is still a modal body. */
  inOwnBody: () => boolean;
  /** Aborts the MusicBrainz search that runs now, if any, for example before the panel is replaced. */
  abortSearch: () => void;
  /** Makes the panel stale: search and export stop, and the status shows the message. */
  disable: (message: string) => void;
}

/** The state of each panel element. */
const panels = new WeakMap<Element, Panel>();
/** The last panel built for each modal body. MINC can replace the body's contents, panel included. */
const bodyPanels = new WeakMap<Element, Panel>();

const RELOADING = "MINC is reloading the track list, wait for it";
const RETIRED = "This product view changed; close and open the product again";
const POSITIONS_UNKNOWN = "MINC does not show which disc is which, so the ISRCs cannot be sent; wait for the page to load, or close and open the product again";

/**
 * Disables each panel in `root` that is no longer in the modal body it was built for, for example because
 * that element lost its modal-body class. Such a panel gets no more updates, so its data can be stale.
 */
export function retireStrayPanels(root: Element): void {
  for (const e of Array.from(root.querySelectorAll(PANEL))) {
    const panel = panels.get(e);
    if (panel && !panel.inOwnBody()) panel.disable(RETIRED);
  }
}

/**
 * Adds the panel to a product modal body. It skips a body that already holds a panel built from the same
 * MINC data (product and every track), so a body whose contents MINC replaces, that now shows another
 * product, or whose track cells changed gets a fresh panel. When MINC removes the track data of any disc
 * (for example while it reloads the modal), the existing panel is disabled until the data comes back.
 */
export function enhanceModalBody(body: Element, deps: UiDeps): boolean {
  // A panel that left this body (for example with contents that MINC replaced) stops its search.
  const last = bodyPanels.get(body);
  if (last && !last.inOwnBody()) last.disable(RETIRED);
  const release = parseProductModal(body);
  const detail = body.querySelector(DETAIL);
  const existing = body.querySelector<HTMLElement>(PANEL);
  const old = existing ? panels.get(existing) : undefined;
  // A missing disc means a partial reload. A panel built from it could export ISRCs to the wrong medium.
  if (!release || !detail || release.missingDiscs.length > 0) {
    old?.disable(RELOADING);
    return false;
  }
  const key = JSON.stringify(release);
  if (existing && old && old.key === key && !old.stale) return false;
  old?.abortSearch();
  existing?.remove();
  const doc = body.ownerDocument;
  const analysis = analyze(release);
  const state: State = { release, analysis, hit: null, mapping: [] };

  const ui = el(doc, "div", PANEL_CLASS);
  ui.style.cssText = "clear:both;padding-top:8px";
  const submit = el(doc, "button", "btn btn-primary btn-sm minc-isrc-mb-submit", "Submit ISRCs to MusicBrainz");
  submit.type = "button";
  const status = el(doc, "span", "minc-isrc-mb-status");
  status.style.marginLeft = "8px";
  // Screen readers announce the lookup messages when they change.
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const picker = el(doc, "div", "minc-isrc-mb-picker");
  picker.hidden = true;
  const mappingBox = el(doc, "div", "minc-isrc-mb-mapping");
  mappingBox.hidden = true;
  const warnings = el(doc, "div", "minc-isrc-mb-warnings");
  const open = el(doc, "button", "btn btn-success btn-sm minc-isrc-mb-open", "Open MagicISRC");
  open.type = "button";
  open.hidden = true;
  ui.append(submit, status, picker, mappingBox, warnings, open);
  detail.appendChild(ui);

  /** Aborts the search that runs now, if any. */
  let searching: AbortController | null = null;

  const panel: Panel = {
    key,
    stale: false,
    inOwnBody: () => ui.isConnected && body.matches(MODAL_BODY) && ui.closest(MODAL_BODY) === body,
    abortSearch: () => {
      searching?.abort();
      searching = null;
    },
    disable: (message) => {
      if (panel.stale) return;
      panel.stale = true;
      panel.abortSearch();
      submit.disabled = true;
      open.disabled = true;
      status.textContent = message;
    },
  };
  panels.set(ui, panel);
  bodyPanels.set(body, panel);

  /** True when search and export may use the panel's data: it is current and in the open modal's body. */
  const isLive = () => !panel.stale && panel.inOwnBody() && body.closest(MODAL)?.matches(MODAL_OPEN) === true;

  // Without certain disc positions, ISRCs could go to the wrong medium.
  if (release.positionsUnknown) {
    submit.disabled = true;
    status.textContent = POSITIONS_UNKNOWN;
    return true;
  }

  if (analysis.submittableDiscs.length === 0) {
    submit.disabled = true;
    status.textContent = "No ISRC in this product";
    return true;
  }

  /** True once the panel is stale or out of its modal body; such a panel shows no more search results. */
  const isDropped = () => panel.stale || !panel.inOwnBody();

  const setStatus = (msg: string) => {
    if (!panel.stale) status.textContent = msg;
  };

  /** Changes one disc's row of the mapping. The state is the only copy that warnings and export read. */
  const updateMapping = (disc: number, change: Partial<DiscMapping>) => {
    state.mapping = state.mapping.map((m) => (m.disc === disc ? { ...m, ...change } : m));
    renderWarnings();
  };

  const renderWarnings = () => {
    // One check gives both the warnings and the errors that block export.
    const check = checkMapping(release, state.mapping, state.hit);
    const noneIncluded = !state.mapping.some((m) => m.included);
    open.disabled = panel.stale || check.errors.length > 0 || noneIncluded;
    warnings.textContent = "";
    const lines: string[] = [];
    if (release.unshownDiscs.length > 0) {
      const list = release.unshownDiscs.map((p) => `Disc ${p}`).join(", ");
      lines.push(`Warning: the set count is ${release.discCount} but MINC shows ${release.discs.length} disc(s); ${list} not exported. Check the mapping.`);
    }
    for (const d of analysis.duplicateIsrcs) lines.push(`Warning: ISRC ${d.isrc} appears on ${d.where.join(" and ")}`);
    for (const m of check.marks) lines.push(`Warning: ${m}`);
    if (noneIncluded) lines.push("Warning: No disc is included; include at least one disc to export its ISRCs");
    if (analysis.tracksWithoutIsrc.length > 0) {
      const list = analysis.tracksWithoutIsrc.map((t) => `Disc ${t.disc} track ${t.track}`).join(", ");
      lines.push(`Note: ${analysis.tracksWithoutIsrc.length} track(s) without ISRC will be skipped: ${list}`);
    }
    for (const line of lines) {
      const p = el(doc, "div", line.startsWith("Warning") ? "text-danger" : "text-muted", line);
      warnings.appendChild(p);
    }
  };

  const renderMapping = () => {
    mappingBox.textContent = "";
    const table = el(doc, "table", "table table-condensed");
    table.style.marginTop = "8px";
    const thead = el(doc, "thead");
    const hr = el(doc, "tr");
    for (const h of ["Include", "minc disc", "MusicBrainz medium"]) hr.appendChild(el(doc, "th", "", h));
    thead.appendChild(hr);
    const tbody = el(doc, "tbody");
    for (const m of state.mapping) {
      const disc = release.discs.find((d) => d.position === m.disc)!;
      const tr = el(doc, "tr");
      tr.dataset.disc = String(m.disc);
      const tdInc = el(doc, "td");
      const box = el(doc, "input");
      box.type = "checkbox";
      box.checked = m.included;
      box.setAttribute("aria-label", `Include Disc ${m.disc}`);
      box.addEventListener("change", () => updateMapping(m.disc, { included: box.checked }));
      tdInc.appendChild(box);
      const isrcCount = disc.tracks.filter((t) => t.isrc !== null).length;
      const tdDisc = el(doc, "td", "", `Disc ${disc.position} ${disc.format}, ${disc.tracks.length} tracks, ${isrcCount} ISRCs`);
      const tdMed = el(doc, "td");
      if (state.hit) {
        const sel = el(doc, "select");
        sel.setAttribute("aria-label", `MusicBrainz medium for Disc ${m.disc}`);
        const options = state.hit.media.map((med) => {
          const opt = el(doc, "option", "", `Medium ${med.position}: ${med.format ?? "?"}, ${med.trackCount} tracks`);
          opt.value = String(med.position);
          return { position: med.position, opt };
        });
        // A stored medium that the release does not have stays visible, so the control shows what export uses.
        if (!state.hit.media.some((med) => med.position === m.medium)) {
          const opt = el(doc, "option", "", `Medium ${m.medium}: not on this release`);
          opt.value = String(m.medium);
          opt.disabled = true;
          options.push({ position: m.medium, opt });
        }
        options.sort((a, b) => a.position - b.position);
        for (const { opt } of options) sel.appendChild(opt);
        sel.value = String(m.medium);
        sel.addEventListener("change", () => updateMapping(m.disc, { medium: Number(sel.value) }));
        tdMed.appendChild(sel);
      } else {
        tdMed.textContent = `Medium ${m.medium} (by position)`;
      }
      tr.append(tdInc, tdDisc, tdMed);
      tbody.appendChild(tr);
    }
    table.append(thead, tbody);
    mappingBox.appendChild(table);
    mappingBox.hidden = false;
    renderWarnings();
    open.hidden = false;
  };

  /** Picks a release with usable media, or none for the no-MBID path. `note` is added to the status. */
  const choose = (hit: MbReleaseHit | null, note = "") => {
    state.hit = hit;
    state.mapping = defaultMapping(release, analysis, hit);
    picker.hidden = true;
    setStatus((hit ? `Release: ${hit.title} (${hit.date ?? "no date"})` : "No MusicBrainz release chosen") + note);
    renderMapping();
  };

  const noMbidButton = () => {
    const b = el(doc, "button", "btn btn-default btn-xs minc-isrc-mb-nombid", "No MBID, paste it in MagicISRC");
    b.type = "button";
    b.addEventListener("click", () => choose(null));
    return b;
  };

  const renderPicker = (hits: MbReleaseHit[], showSearchLink: boolean) => {
    picker.textContent = "";
    const list = el(doc, "ul", "list-unstyled");
    for (const h of hits) {
      const li = el(doc, "li");
      const use = el(doc, "button", "btn btn-default btn-xs minc-isrc-mb-use", "Use this");
      use.type = "button";
      use.addEventListener("click", () => choose(h));
      const dateSegment = `${h.date ?? "no date"}${h.country ? ` ${h.country}` : ""}`;
      const catalogSegment = h.catalogNumbers.length > 0 ? h.catalogNumbers.join(", ") : "";
      const segments = [h.title, h.artist, dateSegment, catalogSegment, mediaSummary(h)];
      const desc = ` ${segments.filter(Boolean).join(" — ")}`;
      li.append(use, doc.createTextNode(desc));
      list.appendChild(li);
    }
    const last = el(doc, "li");
    last.appendChild(noMbidButton());
    if (showSearchLink) {
      const a = el(doc, "a", "", " Search MusicBrainz by catalog number");
      a.href = mbSearchUrl(release.catalogNumber);
      a.target = "_blank";
      a.rel = "noopener";
      last.append(doc.createTextNode(" "), a);
    }
    list.appendChild(last);
    picker.appendChild(list);
    picker.hidden = false;
  };

  submit.addEventListener("click", async () => {
    if (!isLive()) return;
    submit.disabled = true;
    open.hidden = true;
    mappingBox.hidden = true;
    warnings.textContent = "";
    picker.hidden = true;
    picker.textContent = "";
    setStatus("Searching MusicBrainz...");
    const controller = new AbortController();
    searching = controller;
    try {
      const hits = await deps.search(release, controller.signal);
      // MINC reloaded or replaced the modal while the search ran; this panel no longer shows its data.
      if (isDropped()) return;
      // A release without usable media has nowhere to put the ISRCs, so it is never offered as a choice.
      const usable = hits.filter((h) => h.media.length > 0);
      const unusable = hits.filter((h) => h.media.length === 0);
      const skipped = unusable.length > 0 ? `; ${unusable.length} without usable media not shown` : "";
      if (usable.length === 1) choose(usable[0], skipped);
      else if (usable.length > 1) {
        setStatus(`${usable.length} MusicBrainz releases found, pick one${skipped}`);
        renderPicker(usable, false);
      } else if (unusable.length > 0) {
        const titles = unusable.map((h) => h.title).join(", ");
        const subject = unusable.length === 1 ? `Release ${titles} has` : `Releases ${titles} have`;
        setStatus(`${subject} no usable media on MusicBrainz; use No MBID or search MusicBrainz by catalog number`);
        renderPicker([], true);
      } else {
        setStatus("No MusicBrainz release found");
        renderPicker([], true);
      }
    } catch (e) {
      if (isDropped()) return;
      setStatus(`MusicBrainz lookup failed (${e instanceof Error ? e.message : String(e)}). Try again.`);
      renderPicker([], false);
    } finally {
      if (searching === controller) searching = null;
      submit.disabled = panel.stale;
    }
  });

  open.addEventListener("click", () => {
    if (!isLive()) return;
    try {
      const entries = collectEntries(release, state.mapping);
      if (entries.length === 0) {
        setStatus("No ISRCs to export; include at least one disc");
        return;
      }
      const url = buildMagicIsrcUrl({ mbid: state.hit?.mbid ?? null, editNote: buildEditNote(release, deps.version), entries });
      deps.open(url);
    } catch (e) {
      setStatus(`MagicISRC URL not built (${e instanceof Error ? e.message : String(e)})`);
    }
  });

  return true;
}
