import type { Change } from "./diff";
import type { Commit } from "./history";
import type { Mode } from "./commit";

export interface Workspace {
  branch: string;
  branches: string[];
  files: Change[];
  commits: Commit[];
  ahead: number;
  behind: number;
}

export type Action =
  | { kind: "commit"; mode: Mode; paths: string[]; message: string }
  | { kind: "discard"; path: string }
  | { kind: "create" | "switch" | "delete" | "merge" | "update"; branch: string }
  | { kind: "pull" | "push" };
