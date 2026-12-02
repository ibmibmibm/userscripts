import { el } from "../../../lib/dom";
import type { TargetType } from "./mapping";
import { isExact, type Pick } from "./match";
import type { EntityHit } from "./types";

// The same class prefix as MARKER in ui.ts, which imports this module.
const MARKER = "jasrac-minc-mb";

/** The search of a credit name: running, failed, or its hits. */
export type LookupState = "loading" | "failed" | EntityHit[];

export interface CellState {
  type: TargetType;
  target: string;
  lookup: LookupState;
  pick: Pick;
  recent: Set<string>;
}

export interface PickCell {
  element: HTMLTableCellElement;
  render: (state: CellState) => void;
}

interface Option {
  value: string;
  text: string;
}

function hitText(h: EntityHit, exact: boolean, recent: boolean): string {
  return (
    h.name +
    (h.disambiguation ? ` (${h.disambiguation})` : "") +
    (h.type ? ` · ${h.type}` : "") +
    (h.area ? ` · ${h.area}` : "") +
    (exact ? " · exact" : "") +
    (recent ? " · recent" : "")
  );
}

/** "name only", then the hits with the recent ones first, then the pick when no hit has its MBID. */
function options(s: CellState): Option[] {
  const hits = Array.isArray(s.lookup) ? s.lookup : [];
  const sorted = [...hits.filter((h) => s.recent.has(h.mbid)), ...hits.filter((h) => !s.recent.has(h.mbid))];
  const out: Option[] = [{ value: "", text: "name only" }];
  for (const h of sorted) out.push({ value: h.mbid, text: hitText(h, isExact(h, s.target), s.recent.has(h.mbid)) });
  if (s.pick.mbid && !hits.some((h) => h.mbid === s.pick.mbid)) out.push({ value: s.pick.mbid, text: s.pick.name });
  return out;
}

/**
 * One MusicBrainz cell: a select of the candidates, a link to the picked entity, and the state of the
 * search with a Retry button after a failure. The options are rebuilt only when they change, so a
 * select keeps its focus.
 */
export function createPickCell(
  doc: Document,
  onChange: (mbid: string | null, name: string) => void,
  onRetry: () => void,
): PickCell {
  const element = el(doc, "td", `${MARKER}-pick-cell`);
  const select = el(doc, "select", `${MARKER}-pick`);
  select.setAttribute("aria-label", "MusicBrainz entity");
  const link = el(doc, "a", `${MARKER}-pick-link`, "open");
  link.target = "_blank";
  link.rel = "noopener";
  const status = el(doc, "span", `${MARKER}-pick-status`);
  element.append(select, " ", status);
  let shown = "";
  select.addEventListener("change", () => {
    const opt = select.selectedOptions[0];
    if (select.value === "") onChange(null, "");
    else onChange(select.value, opt?.dataset.name ?? opt?.textContent ?? "");
  });

  const render = (s: CellState) => {
    const opts = options(s);
    const key = JSON.stringify(opts);
    if (key !== shown) {
      shown = key;
      select.textContent = "";
      const hits = Array.isArray(s.lookup) ? s.lookup : [];
      for (const o of opts) {
        const option = el(doc, "option", "", o.text);
        option.value = o.value;
        option.dataset.name = hits.find((h) => h.mbid === o.value)?.name ?? o.text;
        select.appendChild(option);
      }
    }
    select.value = s.pick.mbid ?? "";
    if (s.pick.mbid) {
      link.href = `https://musicbrainz.org/${s.type}/${s.pick.mbid}`;
      if (!link.parentNode) select.after(" ", link);
    } else if (link.parentNode) {
      link.previousSibling?.remove();
      link.remove();
    }
    status.textContent =
      s.lookup === "loading"
        ? "looking up…"
        : s.lookup === "failed"
          ? "lookup failed "
          : s.pick.source === "conflict"
            ? "several on this work, choose one"
            : "";
    if (s.lookup === "failed") {
      const retry = el(doc, "button", `${MARKER}-pick-retry`, "Retry");
      retry.type = "button";
      retry.addEventListener("click", onRetry);
      status.appendChild(retry);
    }
  };
  return { element, render };
}
