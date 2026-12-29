// Git 以 LF 分隔补丁行。一个 @@ 范围可以包含多处 NSH 导航变更。
// 只记录分隔行和偏移，避免为 1 MiB 扩大预览复制每行文本。
export function patchRanges(patch: string) {
  const ranges: { index: number; label: string; line?: number }[] = [];
  let start = patch.startsWith("@@ ") ? 0 : patch.indexOf("\n@@ ") + 1;
  if (!start && !patch.startsWith("@@ ")) return ranges;
  do {
    const end = patch.indexOf("\n", start);
    const label = patch.slice(start, end < 0 ? undefined : end).trimEnd();
    const hit = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(label);
    ranges.push({ index: start, label, line: hit ? Math.max(1, Number(hit[1])) : undefined });
    if (end < 0) break;
    start = patch.indexOf("\n@@ ", end) + 1;
  } while (start);
  return ranges;
}
