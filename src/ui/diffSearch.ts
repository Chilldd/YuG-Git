import type { DiffDecoration } from "nsh/base";
import type { ViewStyle } from "nsh";

export type DiffSearchScope = "both" | "old" | "new";

export interface DiffSearchOptions {
  scope?: DiffSearchScope;
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regex?: boolean;
}

export interface DiffSearchMatch {
  index: number;
  side: "old" | "new" | "both";
  oldLine: number | null;
  newLine: number | null;
  startCol: number;
  endCol: number;
  splitRow: number;
  unifiedRow: number;
  separatorsBefore: number;
}

export interface DiffSearchResult {
  matches: DiffSearchMatch[];
  truncated: boolean;
  invalidRegex: string | null;
  totalSplitRows: number;
  totalUnifiedRows: number;
  totalSeparators: number;
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const WORD_CHAR_RE = /[\p{L}\p{N}_$]/u;
const MAX_MATCHES = 2000;

interface ParsedLine {
  kind: "context" | "old" | "new";
  text: string;
  oldLine: number | null;
  newLine: number | null;
  splitRow: number;
  unifiedRow: number;
  separatorsBefore: number;
}

function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : "";
  const after = end < text.length ? text[end] : "";
  return (!before || !WORD_CHAR_RE.test(before)) && (!after || !WORD_CHAR_RE.test(after));
}

interface ParsedPatch {
  lines: ParsedLine[];
  totalSplitRows: number;
  totalUnifiedRows: number;
  totalSeparators: number;
}

// 单槽缓存当前活跃 patch 的行结构，切文件即覆盖，零常驻内存增长，避免连续键入搜索词重复解析整份 diff。
let cachedPatchSource: string | null = null;
let cachedPatchParsed: ParsedPatch | null = null;

function getParsedPatchLines(patch: string): ParsedPatch {
  if (cachedPatchSource === patch && cachedPatchParsed) {
    return cachedPatchParsed;
  }
  const parsed = parsePatchLines(patch);
  cachedPatchSource = patch;
  cachedPatchParsed = parsed;
  return parsed;
}

function parsePatchLines(patch: string): ParsedPatch {
  const rawLines = patch.split(/\r?\n/);
  const lines: ParsedLine[] = [];
  let inHunk = false;
  let oldLine = 0;
  let newLine = 0;
  let splitRow = 0;
  let unifiedRow = 0;
  let separators = 0;

  let i = 0;
  while (i < rawLines.length) {
    const raw = rawLines[i];
    const header = HUNK_HEADER_RE.exec(raw);
    if (header) {
      inHunk = true;
      separators += 1;
      oldLine = Math.max(0, Number(header[1]) - 1);
      newLine = Math.max(0, Number(header[2]) - 1);
      i += 1;
      continue;
    }
    if (!inHunk) {
      i += 1;
      continue;
    }
    if (raw.startsWith("\\")) {
      i += 1;
      continue;
    }
    if (raw.startsWith(" ")) {
      lines.push({
        kind: "context",
        text: raw.slice(1),
        oldLine,
        newLine,
        splitRow,
        unifiedRow,
        separatorsBefore: separators,
      });
      oldLine += 1;
      newLine += 1;
      splitRow += 1;
      unifiedRow += 1;
      i += 1;
      continue;
    }
    if (raw.startsWith("-") || raw.startsWith("+")) {
      const blockSplitStart = splitRow;
      let delCount = 0;
      let addCount = 0;
      while (i < rawLines.length) {
        const cur = rawLines[i];
        if (cur.startsWith("\\")) {
          i += 1;
          continue;
        }
        if (cur.startsWith("-")) {
          lines.push({
            kind: "old",
            text: cur.slice(1),
            oldLine,
            newLine: null,
            splitRow: blockSplitStart + delCount,
            unifiedRow,
            separatorsBefore: separators,
          });
          oldLine += 1;
          delCount += 1;
          unifiedRow += 1;
          i += 1;
          continue;
        }
        if (cur.startsWith("+")) {
          lines.push({
            kind: "new",
            text: cur.slice(1),
            oldLine: null,
            newLine,
            splitRow: blockSplitStart + addCount,
            unifiedRow,
            separatorsBefore: separators,
          });
          newLine += 1;
          addCount += 1;
          unifiedRow += 1;
          i += 1;
          continue;
        }
        break;
      }
      splitRow = blockSplitStart + Math.max(delCount, addCount);
      continue;
    }
    i += 1;
  }

  return {
    lines,
    totalSplitRows: splitRow,
    totalUnifiedRows: unifiedRow,
    totalSeparators: separators,
  };
}

export function searchPatch(
  patch: string,
  query: string,
  options: DiffSearchOptions | DiffSearchScope = {},
): DiffSearchResult {
  const opts: DiffSearchOptions = typeof options === "string" ? { scope: options } : options;
  const scope = opts.scope ?? "both";
  const caseSensitive = !!opts.caseSensitive;
  const wholeWord = !!opts.wholeWord;
  const useRegex = !!opts.regex;
  const parsed = getParsedPatchLines(patch);
  if (!query) {
    return {
      matches: [],
      truncated: false,
      invalidRegex: null,
      totalSplitRows: parsed.totalSplitRows,
      totalUnifiedRows: parsed.totalUnifiedRows,
      totalSeparators: parsed.totalSeparators,
    };
  }

  let compiled: RegExp | null = null;
  if (useRegex) {
    try {
      compiled = new RegExp(query, caseSensitive ? "g" : "gi");
    } catch (err) {
      return {
        matches: [],
        truncated: false,
        invalidRegex: err instanceof Error ? err.message : "无效的正则表达式",
        totalSplitRows: parsed.totalSplitRows,
        totalUnifiedRows: parsed.totalUnifiedRows,
        totalSeparators: parsed.totalSeparators,
      };
    }
  }

  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: DiffSearchMatch[] = [];
  let truncated = false;

  for (const line of parsed.lines) {
    if (scope === "old" && line.kind === "new") continue;
    if (scope === "new" && line.kind === "old") continue;

    if (compiled) {
      compiled.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = compiled.exec(line.text)) !== null) {
        if (m[0].length === 0) {
          compiled.lastIndex += 1;
          continue;
        }
        const start = m.index;
        const end = start + m[0].length;
        if (wholeWord && !isWordBoundary(line.text, start, end)) continue;
        if (matches.length >= MAX_MATCHES) {
          truncated = true;
          break;
        }
        matches.push({
          index: matches.length,
          side: line.kind === "context" ? "both" : line.kind,
          oldLine: line.oldLine,
          newLine: line.newLine,
          startCol: start,
          endCol: end,
          splitRow: line.splitRow,
          unifiedRow: line.unifiedRow,
          separatorsBefore: line.separatorsBefore,
        });
      }
    } else {
      const hay = caseSensitive ? line.text : line.text.toLowerCase();
      let from = 0;
      while (from <= hay.length - needle.length) {
        const pos = hay.indexOf(needle, from);
        if (pos === -1) break;
        const end = pos + needle.length;
        if (!wholeWord || isWordBoundary(line.text, pos, end)) {
          if (matches.length >= MAX_MATCHES) {
            truncated = true;
            break;
          }
          matches.push({
            index: matches.length,
            side: line.kind === "context" ? "both" : line.kind,
            oldLine: line.oldLine,
            newLine: line.newLine,
            startCol: pos,
            endCol: end,
            splitRow: line.splitRow,
            unifiedRow: line.unifiedRow,
            separatorsBefore: line.separatorsBefore,
          });
        }
        from = pos + needle.length;
      }
    }
    if (truncated) break;
  }

  return {
    matches,
    truncated,
    invalidRegex: null,
    totalSplitRows: parsed.totalSplitRows,
    totalUnifiedRows: parsed.totalUnifiedRows,
    totalSeparators: parsed.totalSeparators,
  };
}

export function buildSearchDecorations(
  matches: readonly DiffSearchMatch[],
  activeIndex: number,
  scope: DiffSearchScope,
  patchPath: string | null,
  styles: { match: ViewStyle; active: ViewStyle; activeLine?: ViewStyle },
): DiffDecoration[] {
  if (!matches.length || patchPath === null) return [];
  const result: DiffDecoration[] = [];
  for (const m of matches) {
    const isActive = m.index === activeIndex;
    const style = isActive ? styles.active : styles.match;
    const lineStyle = isActive ? styles.activeLine : undefined;
    if (m.oldLine !== null && (scope === "both" || scope === "old")) {
      result.push({
        side: "old",
        path: patchPath,
        range: {
          start: { line: m.oldLine, column: m.startCol },
          end: { line: m.oldLine, column: m.endCol },
        },
        style,
        ...(lineStyle ? { lineStyle } : {}),
      });
    }
    if (m.newLine !== null && (scope === "both" || scope === "new")) {
      result.push({
        side: "new",
        path: patchPath,
        range: {
          start: { line: m.newLine, column: m.startCol },
          end: { line: m.newLine, column: m.endCol },
        },
        style,
        ...(lineStyle ? { lineStyle } : {}),
      });
    }
  }
  return result;
}
