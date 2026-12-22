import type { ThemeRole } from "./theme.js";

export interface LogPart {
  readonly text: string;
  readonly role?: Exclude<ThemeRole, "date" | "heading">;
}

const LINK_PATTERN =
  /\[\[(?<page>[^\]|]+)\|(?<display>[^\]]+)\]\]|\[\[(?<bare>[^\]|]+)\]\]|\[(?<label>[^\]]+)\](?<url>\()/g;

export function logLineParts(line: string): LogPart[] {
  const listMarker = /^([-+*])(?=\s)/.exec(line);
  if (listMarker === null) {
    return inlineParts(line);
  }

  const marker = listMarker[1]!;
  const remainder = line.slice(marker.length);
  const timedEntry =
    /^(\s+)\*((?:[01]\d|2[0-3]):[0-5]\d)\*(\s+)-(\s+)(.*)$/.exec(remainder);
  const renderedMarker: LogPart = { role: "list_marker", text: marker };
  if (timedEntry === null) {
    return [renderedMarker, ...inlineParts(remainder)];
  }
  const [, beforeTime, timestamp, beforeSeparator, afterSeparator, message] =
    timedEntry;
  return [
    renderedMarker,
    { text: beforeTime! },
    { role: "timestamp", text: timestamp! },
    { text: beforeSeparator! },
    { role: "entry_separator", text: "-" },
    { text: afterSeparator! },
    ...inlineParts(message!),
  ];
}

function inlineParts(text: string): LogPart[] {
  const parts: LogPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(LINK_PATTERN)) {
    const index = match.index;
    if (index < cursor) {
      continue;
    }
    const isExternal = match.groups?.["url"] !== undefined;
    const end = isExternal
      ? findLinkDestinationEnd(text, index + match[0].length)
      : index + match[0].length;
    if (end === undefined) {
      continue;
    }
    addCodeAndEmphasis(parts, text.slice(cursor, index));
    const display =
      match.groups?.["display"] ??
      match.groups?.["page"] ??
      match.groups?.["bare"] ??
      match.groups?.["label"] ??
      match[0];
    const role = isExternal ? "external_link" : "wiki_link";
    parts.push({ role, text: display });
    cursor = end;
  }
  addCodeAndEmphasis(parts, text.slice(cursor));
  return parts;
}

// The opening parenthesis has already been consumed by LINK_PATTERN.
function findLinkDestinationEnd(
  text: string,
  start: number,
): number | undefined {
  let depth = 1;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") {
      index += 1;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return index + 1;
      }
    }
  }
  return undefined;
}

function addCodeAndEmphasis(parts: LogPart[], text: string): void {
  const pattern = /`([^`]+)`/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    addEmphasis(parts, text.slice(cursor, match.index));
    const content = match[1]!;
    parts.push({ role: "inline_code", text: content });
    cursor = match.index + match[0].length;
  }
  addEmphasis(parts, text.slice(cursor));
}

function addEmphasis(parts: LogPart[], text: string): void {
  const pattern = /\*\*([^*]+)\*\*|\*([^*]+)\*|_([^_]+)_/g;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    if (cursor < match.index)
      parts.push({ role: "message", text: text.slice(cursor, match.index) });
    parts.push({
      role: match[1] === undefined ? "emphasis" : "strong",
      text: match[1] ?? match[2] ?? match[3] ?? match[0],
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length)
    parts.push({ role: "message", text: text.slice(cursor) });
}
