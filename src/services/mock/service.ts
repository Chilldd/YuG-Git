import type { GitCapabilities, GitService } from "../../contracts/git";
import { succeeded } from "../../contracts/result";
import { branchApi } from "./branches";
import { commitApi } from "./commits";
import { historyApi } from "./history";
import { repositoryApi } from "./repository";
import { stashApi } from "./stashes";
import { createMockStore } from "./store";
import { worktreeApi } from "./worktrees";

const mockCapabilities: GitCapabilities = {
  demoControls: false,
  branchWrite: true,
  remoteSync: true,
  discard: true,
  commit: true,
  history: true,
  fileWatch: false,
  worktreeManage: true,
  stash: true,
  historyFilter: true,
  diffContextExpand: true,
};

export function mockService(): GitService {
  const store = createMockStore();
  return {
    capabilities: mockCapabilities,
    ...repositoryApi(store),
    ...historyApi(store),
    ...commitApi(store),
    ...branchApi(store),
    ...worktreeApi(store),
    ...stashApi(store),
    async startWatch() {
      return succeeded(undefined);
    },
    setWatchMode() {},
    stopWatch() {},
    async stopWatchAndWait() {},
  };
}
