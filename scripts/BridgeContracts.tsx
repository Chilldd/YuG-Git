import { mount, signal, Text } from "nsh";
import { GitClient, type GitError } from "yug-git-native";

const status = signal("正在检查桥接契约");
mount(() => <Text>{status()}</Text>);

// 测试运行器只在隔离副本中注入仓库和工具路径。
const fixture = JSON.parse("null") as { review: string; cloned: string; node: string; tool: string } | null;

function check(value: unknown, method: string): asserts value {
  if (!value) throw new Error(method);
}

async function verifyReview(client: GitClient, paths: NonNullable<typeof fixture>) {
  const review = (await client.openFolder(paths.review)).worktree;
  check(review, "打开审阅测试仓库");
  const head = (await client.history(review.id, null, 0, 1)).page?.commits[0];
  check(head?.parentIds.length === 1, "读取审阅测试提交");
  const path = "large.txt";
  const parent = head.parentIds[0];
  const preview = (await client.commitFileDiff(review.id, head.id, parent, path)).content;
  check(preview?.kind === "text" && preview.truncated, "历史差异预览截断");
  const large = (await client.commitFileDiffLarge(review.id, head.id, parent, path, false)).content;
  check(large?.kind === "text" && !large.truncated && large.text.includes("+large history tail"), "commitFileDiffLarge");

  const hunkPath = "hunks.txt";
  const patch = (await client.fileDiffForPreview(review.id, hunkPath, "headToWorktree", false, false)).content;
  check(patch?.kind === "text" && !patch.truncated && patch.text.includes("+discarded hunk") && patch.text.includes("+remaining hunk"),
    "fileDiffForPreview");
  const discarded = await client.discardHunk(review.id, hunkPath, "main", head.id, patch.text, 0, false);
  check(discarded.ok && discarded.path === hunkPath, "discardHunk " + (discarded.error?.reason ?? ""));

  const launch = await client.launchExternalTool(review.id, null, paths.tool, paths.node, "generic", null);
  check(launch.ok, "launchExternalTool " + (launch.error?.reason ?? ""));
  const clone = await client.cloneRepository("ssh://git@fixture.invalid/bridge.git", paths.cloned);
  check(clone.ok, "cloneRepository " + (clone.error?.reason ?? ""));
  const cloned = (await client.openFolder(paths.cloned)).worktree;
  check(cloned, "打开克隆的测试仓库");
  const clonedHead = (await client.history(cloned.id, null, 0, 1)).page?.commits[0];
  check(clonedHead?.id === head.id, "克隆保留提交");
  const revert = await client.revertCommit(cloned.id, "main", head.id, head.id);
  check(revert.ok, "revertCommit " + (revert.error?.reason ?? ""));
  check((await client.removeRepository(cloned.id)).ok, "从测试设置移除克隆仓库");
  check((await client.removeRepository(review.id)).ok, "从测试设置移除审阅仓库");
}

async function verify() {
  check(fixture, "缺少隔离的审阅测试夹具");
  const client = new GitClient();
  const id = "primary";
  check((await client.initialize()).ok, "initialize");
  check((await client.gitVersion()).version, "gitVersion");
  const repo = (await client.repositories()).repositories.find(item => item.id === id);
  if (!repo) throw new Error("repositories");
  const active = (await client.activateRepository(id)).worktree;
  if (!active || active.id !== id) throw new Error("activateRepository");
  check((await client.openFolder(active.root)).worktree?.id === id, "openFolder");
  check((await client.setPinned(id, true)).ok, "setPinned");
  check((await client.overview(id)).overview?.files.some(file => file.path === "B.txt"), "overview");
  check((await client.fileDiff(id, "B.txt", "headToWorktree")).content, "fileDiff");
  const first = (await client.history(id, null, 0, 1)).page?.commits[0];
  if (!first || !first.id || first.parentIds.length) throw new Error("history");
  check((await client.commitDetail(id, first.id)).detail, "commitDetail");
  check((await client.commitFileDiff(id, first.id, null, "A.txt")).content, "commitFileDiff");
  check((await client.listWorktrees(id)).worktrees.length === 2, "listWorktrees");
  check((await client.listStashes(id)).stashes.length === 0, "listStashes");
  check((await client.saveDraft(id, "契约草稿", ["B.txt"])).ok, "saveDraft");
  const draft = (await client.loadDraft(id)).draft;
  check(draft?.message === "契约草稿" && draft.selectedPaths[0] === "B.txt", "loadDraft");
  check((await client.clearDraft(id)).ok, "clearDraft");
  check((await client.previewCommit(id, "预览", ["B.txt"])).preview, "previewCommit");
  client.cancelPreview();
  check((await client.startWatch(id, "active", () => {})).ok, "startWatch");
  client.setWatchMode(id, "inactive");
  client.stopWatch();
  await client.stopWatchAndWait();

  // 未登记的仓库必须在实际写入前被拒绝，并返回可供前端展示的错误。
  const missing = "not-registered";
  const rejected = async (name: string, command: Promise<{ ok: boolean; error?: GitError | null }>) => {
    const result = await command;
    check(result.ok === false && result.error?.kind && result.error.operation && result.error.reason, name);
  };
  await rejected("removeRepository", client.removeRepository(missing));
  await rejected("relocateRepository", client.relocateRepository(missing, active.root));
  await rejected("commit", client.commit(id, "expired"));
  await rejected("discardFile", client.discardFile(missing, "A.txt"));
  await rejected("pull", client.pull(missing));
  await rejected("push", client.push(missing));
  await rejected("fetch", client.fetch(missing));
  await rejected("switchBranch", client.switchBranch(missing, "topic"));
  await rejected("createBranch", client.createBranch(missing, "new"));
  await rejected("mergeBranch", client.mergeBranch(missing, "topic"));
  await rejected("updateAndMergeBranch", client.updateAndMergeBranch(missing, "topic"));
  await rejected("abortMerge", client.abortMerge(missing));
  await rejected("deleteBranch", client.deleteBranch(missing, "topic", false));
  await rejected("createWorktree", client.createWorktree(missing, "new", "main", active.root));
  await rejected("removeWorktree", client.removeWorktree(missing, active.root, false, false));
  await rejected("stashDetail", client.stashDetail(missing, first.id));
  await rejected("stashFileDiff", client.stashFileDiff(missing, first.id, "A.txt", null, "tracked"));
  await rejected("createStash", client.createStash(missing, null, true));
  await rejected("applyStash", client.applyStash(missing, "stash@{0}", first.id));
  await rejected("popStash", client.popStash(missing, "stash@{0}", first.id));
  await rejected("dropStash", client.dropStash(missing, "stash@{0}", first.id));

  await verifyReview(client, fixture);
  check((await client.activateRepository(id)).worktree?.id === id, "恢复主测试仓库");
}

void verify().then(() => status.set("原生桥接契约通过"), error => status.set("桥接失败 " + String(error)));
