import type { GitError } from "./result";
import type { WorkspaceOverview } from "./overview";

export type Mode = "commit" | "push" | "amend";

export interface Draft {
  message: string;
  selectedPaths: string[];
}
export interface Preview {
  token: string;
  root: string;
  branch: string;
  head?: string | null;
  amend: boolean;
  rewritePublishedWarning: boolean;
  message: string;
  files: { path: string; originalPath?: string | null; action: string }[];
}

export interface Receipt {
  commitId: string;
  branch: string;
  parentIds: string[];
  verification: "matched" | "mismatched" | "unavailable";
  differences: { path: string; expected?: string | null; actual?: string | null }[];
  verificationError: GitError | null;
  overview: WorkspaceOverview | null;
  refreshError: GitError | null;
}
