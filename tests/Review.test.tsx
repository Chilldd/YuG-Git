import { expect, test } from "nsh/test";
import { affectsReview, canReviewPatch, nextReviewPath, sameReviewPatch } from "../src/app/review";
import type { FileStatus, WatchEvent } from "../src/contracts/git";
import type { DiffContent } from "../src/contracts/diff";

const file: FileStatus = {
  path: "src/main.ts", originalPath: null, kind: "regular",
  state: { kind: "changed", index: "unchanged", worktree: "modified" },
  eligibility: { allowed: true, blockReason: null, reasonMessage: null },
};
const diff: DiffContent = { kind: "text", text: "@@ -1 +1 @@\n-old\n+new\n", truncated: false };
const event: WatchEvent = {
  worktreeId: "one", worktreeChanged: true, gitStateChanged: false, gitRefsChanged: false,
  rescan: false, pathsOverflow: false, hasDirEvent: false, touchedPaths: ["src/other.ts"], degradedReason: null,
};

test("审阅只能确认单层完整文本差异，内容相同才通过复核", () => {
  expect(canReviewPatch(file, "headToWorktree", diff)).toBe(true);
  expect(canReviewPatch(file, "headToIndex", diff)).toBe(false);
  expect(canReviewPatch(file, "headToWorktree", { ...diff, truncated: true })).toBe(false);
  expect(canReviewPatch(file, "headToWorktree", { ...diff, kind: "binary" })).toBe(false);
  expect(canReviewPatch({ ...file, state: { ...file.state, index: "modified" } }, "headToWorktree", diff)).toBe(false);
  expect(sameReviewPatch(diff, { ...diff })).toBe(true);
  expect(sameReviewPatch(diff, { ...diff, text: diff.text + "+again" })).toBe(false);
});
test("未选中的审阅文件修改、重命名旧路径或监听不确定时须复核", () => {
  expect(affectsReview(event, file)).toBe(false);
  expect(affectsReview({ ...event, touchedPaths: ["SRC\\main.ts"] }, file)).toBe(true);
  expect(affectsReview(event, { ...file, originalPath: "src/other.ts" })).toBe(true);
  expect(affectsReview({ ...event, gitStateChanged: true }, file)).toBe(true);
  expect(affectsReview({ ...event, pathsOverflow: true }, file)).toBe(true);
  expect(affectsReview({ ...event, touchedPaths: [] }, file)).toBe(true);
  expect(affectsReview(undefined, file)).toBe(true);
});
test("未审阅导航跳过已审阅文件并在列表末尾循环", () => {
  const status = (path: string) => path === "b" ? "reviewed" as const : "unreviewed" as const;
  expect(nextReviewPath(["a", "b", "c"], "a", status)).toBe("c");
  expect(nextReviewPath(["a", "b", "c"], "c", status)).toBe("a");
  expect(nextReviewPath(["a", "b"], "a", status)).toBe(undefined);
});
