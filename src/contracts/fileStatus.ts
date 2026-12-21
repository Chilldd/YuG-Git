import type { FileStatus, StatusCode } from "./git";

const statusGlyph: Record<StatusCode, string> = {
  unchanged: "·",
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typeChanged: "T",
  unmerged: "U",
  untracked: "?",
};

const statusCodeName: Record<StatusCode, string> = {
  unchanged: "无改动",
  modified: "已修改",
  added: "已新增",
  deleted: "已删除",
  renamed: "已重命名",
  copied: "已复制",
  typeChanged: "类型变更",
  unmerged: "冲突",
  untracked: "未跟踪",
};

function hasChange(code: StatusCode | null): code is Exclude<StatusCode, "unchanged"> {
  return !!code && code !== "unchanged";
}

export function fileStatusDisplay(file: FileStatus): {
  label: string;
  tone: "accent" | "add" | "del" | "neutral";
  summary: string;
} {
  const { state } = file;
  if (state.kind === "untracked") {
    return {
      label: "U",
      tone: file.eligibility.allowed ? "add" : "del",
      summary: "未跟踪的新文件",
    };
  }
  if (state.kind === "unmerged") {
    return { label: "!", tone: "del", summary: "存在合并冲突" };
  }

  const idxChanged = hasChange(state.index);
  const wtChanged = hasChange(state.worktree);
  let label = "M";
  let summary = "已修改";

  if (idxChanged && wtChanged) {
    label = statusGlyph[state.index!] + statusGlyph[state.worktree!];
    summary = `暂存区${statusCodeName[state.index!]}，工作区${statusCodeName[state.worktree!]}`;
  } else if (idxChanged) {
    label = statusGlyph[state.index!];
    summary = `已暂存（${statusCodeName[state.index!]}）`;
  } else if (wtChanged) {
    label = statusGlyph[state.worktree!];
    summary = `工作区${statusCodeName[state.worktree!]}`;
  }

  let tone: "accent" | "add" | "del" | "neutral" = "accent";
  if (!file.eligibility.allowed) tone = "del";
  else if (state.index === "added") tone = "add";
  else if (state.index === "deleted" || state.worktree === "deleted") tone = "del";

  return { label, tone, summary };
}
