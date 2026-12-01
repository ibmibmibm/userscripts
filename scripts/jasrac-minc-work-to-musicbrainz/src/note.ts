import { displayTitle } from "./normalize";
import type { WorkInfo } from "./types";

export type NoteBlock = "artists" | "titles" | "credits";
export const SCRIPT_NAME = "JASRAC / MINC work to MusicBrainz";
const MAX_PERFORMERS = 10;

/** `lines` is called only for a block that is not omitted, so a dropped block is not formatted. */
function block(name: string, lines: () => string[], omitted: boolean): string[] {
  if (omitted) return [`${name} omitted, see source page`, ""];
  const l = lines();
  if (l.length === 0) return [];
  return [name, ...l, ""];
}

/** One line per credit, in first-seen order, without repeats. */
function creditLines(info: WorkInfo): string[] {
  const lines = new Set<string>();
  for (const c of info.credits) {
    const prefix = c.source === "NexTone" ? "[NexTone] " : "";
    const paren = c.trust ?? c.society;
    lines.add(`${prefix}${c.role}：${c.name}${paren ? `（${paren}）` : ""}`);
  }
  return [...lines];
}

function titleLines(info: WorkInfo): string[] {
  return info.titles.map((t) => `${t.kind}：${[t.title, t.kana, t.romaji].filter((s) => s !== null).join(" ／ ")}`);
}

function performerLines(info: WorkInfo): string[] {
  const lines = info.artists.slice(0, MAX_PERFORMERS);
  if (info.artists.length > MAX_PERFORMERS) lines.push(`… (${info.artists.length})`);
  return lines;
}

export function buildEditNote(info: WorkInfo, version: string, dropped: Set<NoteBlock> = new Set()): string {
  const ids: string[] = [];
  if (info.jasracCode) ids.push(`JASRAC ${info.jasracCode}`);
  if (info.nextoneCode) ids.push(`NexTone ${info.nextoneCode}`);
  if (info.iswc) ids.push(`ISWC ${info.iswc}`);
  const header = ids.length > 0 ? `${displayTitle(info.title)} (${ids.join(" / ")})` : displayTitle(info.title);

  return [
    header,
    "",
    ...block("CREDITS", () => creditLines(info), dropped.has("credits")),
    ...block("TITLES", () => titleLines(info), dropped.has("titles")),
    ...block("PERFORMERS", () => performerLines(info), dropped.has("artists")),
    info.sourceUrl,
    `${SCRIPT_NAME} v${version}`,
  ].join("\n");
}
