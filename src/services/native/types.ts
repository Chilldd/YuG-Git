import type { GitClient } from "yug-git-native";

export type NativeGitClient = Pick<
  GitClient,
  | "commit" | "loadDraft" | "saveDraft" | "clearDraft" | "previewCommit" | "cancelPreview"
  | "discardFile" | "pull" | "push" | "fetch"
  | "switchBranch" | "createBranch" | "mergeBranch" | "updateAndMergeBranch" | "abortMerge" | "deleteBranch"
  | "listWorktrees" | "createWorktree" | "removeWorktree"
  | "listStashes" | "stashDetail" | "stashFileDiff"
  | "createStash" | "applyStash" | "popStash" | "dropStash"
  | "initialize"
  | "gitVersion"
  | "repositories"
  | "pickFolder"
  | "openFolder"
  | "activateRepository"
  | "setPinned"
  | "removeRepository"
  | "relocateRepository"
  | "history"
  | "commitDetail"
  | "commitFileDiff"
  | "fileDiff"
  | "overview"
  | "startWatch"
  | "setWatchMode"
  | "stopWatch"
  | "stopWatchAndWait"
> & Partial<Pick<GitClient, "fileDiffForPreview" | "commitFileDiffLarge" | "discardHunk" | "launchExternalTool" | "cloneRepository" | "revertCommit">>;
