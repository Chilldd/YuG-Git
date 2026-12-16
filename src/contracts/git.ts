import type { RepositoryEntry, WorktreeInfo } from "./repository";
import type { ServiceResult } from "./result";
import type { Action, Workspace } from "./workspace";

export { pathOf } from "./diff";
export type { Change } from "./diff";
export type { Commit } from "./history";
export type { Mode } from "./commit";
export type { Action, Workspace } from "./workspace";
export type { RepositoryEntry, WorktreeInfo } from "./repository";
export type { GitError, GitErrorKind, ServiceResult } from "./result";

export interface GitService {
  initialize(): Promise<ServiceResult<void>>;
  gitVersion(): Promise<ServiceResult<string>>;
  repositories(): Promise<ServiceResult<RepositoryEntry[]>>;
  openFolder(folder: string): Promise<ServiceResult<WorktreeInfo>>;
  activateRepository(id: string): Promise<ServiceResult<WorktreeInfo>>;
  setPinned(id: string, pinned: boolean): Promise<ServiceResult<void>>;
  removeRepository(id: string): Promise<ServiceResult<void>>;
  relocateRepository(id: string, folder: string): Promise<ServiceResult<WorktreeInfo>>;
  read(id: string): Promise<ServiceResult<Workspace>>;
  execute(id: string, action: Action): Promise<ServiceResult<Workspace>>;
}
