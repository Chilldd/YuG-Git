import { mount, signal, Text } from "nsh";
import { GitClient, type GitError } from "yug-git-native";

const status = signal("正在检查桥接契约");
mount(() => <Text>{status()}</Text>);

function check(value: unknown, method: string) {
  if (!value) throw new Error(method);
}

async function verify() {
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
}

void verify().then(() => status.set("原生桥接契约通过"), error => status.set("桥接失败 " + String(error)));
