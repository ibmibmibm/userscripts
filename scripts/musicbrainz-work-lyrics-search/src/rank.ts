import { fold, prepareNames, preparedNamesOverlap, type PreparedName } from "./normalize";
import { FIELDS, type Field, type Query, type Row, type ScoredRow } from "./types";

/** The query folded once, for scoring many rows against it. */
interface PreparedQuery {
  /** Fields that are empty or only whitespace in the query; they never match. */
  blank: Record<Field, boolean>;
  title: string;
  names: Record<Exclude<Field, "title">, PreparedName[]>;
}

function prepareQuery(query: Query): PreparedQuery {
  return {
    blank: { title: !query.title.trim(), artist: !query.artist.trim(), lyricist: !query.lyricist.trim(), composer: !query.composer.trim() },
    title: fold(query.title),
    names: { artist: prepareNames(query.artist), lyricist: prepareNames(query.lyricist), composer: prepareNames(query.composer) },
  };
}

function fieldMatches(field: Field, query: PreparedQuery, value: string): boolean {
  if (query.blank[field] || !value.trim()) return false;
  if (field === "title") return query.title.length > 0 && query.title === fold(value);
  return preparedNamesOverlap(query.names[field], value);
}

/** The title matches the displayed title or the shorter comparison title; either counts once. */
function rowFieldMatches(field: Field, query: PreparedQuery, row: Row): boolean {
  if (field === "title" && row.matchTitle !== undefined && fieldMatches(field, query, row.matchTitle)) return true;
  return fieldMatches(field, query, row[field]);
}

function scorePrepared(query: PreparedQuery, row: Row): ScoredRow {
  const matched = FIELDS.filter((f) => rowFieldMatches(f, query, row));
  return { row, score: matched.length, matched };
}

export function scoreRow(query: Query, row: Row): ScoredRow {
  return scorePrepared(prepareQuery(query), row);
}

/** Highest score first; equal scores keep the site's order, because Array.prototype.sort is stable. */
export function rankRows(query: Query, rows: Row[]): ScoredRow[] {
  const prepared = prepareQuery(query);
  return rows.map((row) => scorePrepared(prepared, row)).sort((a, b) => b.score - a.score);
}
