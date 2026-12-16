export interface Change {
  dir: string;
  name: string;
  status: "M" | "A" | "D";
  checked: boolean;
  patch: string;
  expandedPatch?: string;
}
export const pathOf = (f: Change) => f.dir + "/" + f.name;
export interface Commit {
  sha: string;
  fullSha: string;
  parents: string[];
  subject: string;
  author: string;
  time: string;
  date: string;
  refs: string[];
  current: boolean;
  lane: number;
  files: Change[];
}
export interface Workspace {
  branch: string;
  branches: string[];
  files: Change[];
  commits: Commit[];
  ahead: number;
  behind: number;
}
export type Mode = "commit" | "push" | "amend";
export type Action =
  | { kind: "commit"; mode: Mode; paths: string[]; message: string }
  | { kind: "discard"; path: string }
  | { kind: "create" | "switch" | "delete" | "merge" | "update"; branch: string }
  | { kind: "pull" | "push" };
export interface GitService {
  repositories: readonly { id: string; path: string; pinned: boolean }[];
  read(id: string): Promise<Workspace>;
  execute(id: string, action: Action): Promise<Workspace>;
}
