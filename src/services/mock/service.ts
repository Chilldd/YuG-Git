import { pathOf, type GitService, type Workspace, type Commit } from "../../contracts/git";
import { repos, changes, branches, history } from "./fixtures";
export function mockService(): GitService {
  const workspaces = new Map<string, Workspace>();
  let sequence = 0;
  function workspace(id: string) {
    let w = workspaces.get(id);
    if (!w) {
      w = { branch: branches[0], branches, files: changes, commits: history, ahead: 1, behind: 2 };
      workspaces.set(id, w);
    }
    return w;
  }
  return {
    repositories: repos,
    async read(id) {
      return workspace(id);
    },
    async execute(id, a) {
      const w = { ...workspace(id) };
      if (
        id === "legacy-sync" &&
        (a.kind === "pull" ||
          a.kind === "push" ||
          a.kind === "update" ||
          (a.kind === "commit" && a.mode === "push"))
      )
        throw Error("远程连接超时，模拟仓库 legacy-sync 当前离线");
      switch (a.kind) {
        case "discard":
          w.files = w.files.filter((f) => pathOf(f) !== a.path);
          break;
        case "pull":
          w.behind = 0;
          break;
        case "push":
          w.ahead = 0;
          break;
        case "switch":
          w.branch = a.branch;
          break;
        case "create":
          if (!a.branch || w.branches.includes(a.branch) || /\s/.test(a.branch))
            throw Error("分支名为空、重复或包含空格");
          w.branches = [a.branch, ...w.branches];
          w.branch = a.branch;
          break;
        case "delete":
          if (a.branch === w.branch) throw Error("不能删除当前分支");
          w.branches = w.branches.filter((b) => b !== a.branch);
          w.commits = w.commits.map((c) => ({ ...c, refs: c.refs.filter((ref) => ref !== a.branch) }));
          break;
        case "merge":
        case "update":
        case "commit": {
          const previous = w.commits[0];
          const amend = a.kind === "commit" && a.mode === "amend";
          const files = a.kind === "commit" ? w.files.filter((f) => a.paths.includes(pathOf(f))) : [];
          if (a.kind === "commit") {
            if (!files.length && !amend) throw Error("请先勾选要提交的文件");
            if (!a.message && !amend) throw Error("请填写提交说明");
            w.files = w.files.filter((f) => !files.includes(f));
          }
          const sha = (0xc120000 + ++sequence).toString(16);
          const parent = a.kind !== "commit" ? w.commits.find((c) => c.refs.includes(a.branch)) : undefined;
          const entry: Commit = {
            sha,
            fullSha: sha.repeat(6).slice(0, 40),
            subject:
              a.kind === "commit" ? a.message || previous.subject : "合并 " + a.branch + " 到 " + w.branch,
            author: "我",
            date: "刚刚",
            time: "刚刚",
            current: true,
            refs: [],
            lane: 0,
            parents: amend
              ? previous.parents
              : [previous.sha, ...(parent && parent !== previous ? [parent.sha] : [])],
            files: amend
              ? [...previous.files.filter((old) => !files.some((f) => pathOf(f) === pathOf(old))), ...files]
              : (parent?.files ?? files),
          };
          w.commits = [entry, ...w.commits.slice(amend ? 1 : 0)];
          w.ahead = a.kind === "commit" && a.mode === "push" ? 0 : w.ahead + (amend ? 0 : 1);
          break;
        }
      }
      workspaces.set(id, w);
      return w;
    },
  };
}
