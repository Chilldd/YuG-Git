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

export function splitCommitMessage(message: string): { subject: string; body: string } {
  const lines = message.trim().split(/\r?\n/);
  const subject = (lines[0] ?? "").trim();
  const body = lines.slice(1).join("\n").trim();
  return { subject, body };
}

function localIso(unixSeconds: number): string {
  const date = new Date(unixSeconds * 1000);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString();
}

export function formatLocalDate(unixSeconds: number): string {
  return localIso(unixSeconds).slice(0, 10);
}

export function formatLocalDateTime(unixSeconds: number): string {
  return localIso(unixSeconds).slice(0, 16).replace("T", " ");
}
