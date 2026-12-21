import type { Change } from "./diff";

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

export type HistoryScope = "currentHead" | "allBranches" | "branch";

export interface Summary {
  id: string;
  parentIds: string[];
  branches: string[];
  tags: string[];
  authorName: string;
  authorEmail: string;
  authorTime: number;
  message: string;
}
export interface HistoryPage {
  startCommit?: string | null;
  commits: Summary[];
  nextOffset?: number | null;
  scanTruncated: boolean;
}
export interface Detail {
  commit: Summary;
  parentId?: string | null;
  files: { path: string; originalPath?: string | null; status: string }[];
}
