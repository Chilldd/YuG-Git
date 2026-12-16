export interface Change {
  path?: string;
  dir: string;
  name: string;
  status: "M" | "A" | "D";
  checked: boolean;
  patch: string;
  expandedPatch?: string;
}

export const pathOf = (f: Change) => f.path ?? (f.dir ? f.dir + "/" + f.name : f.name);

export type Comparison = "headToWorktree" | "headToIndex" | "indexToWorktree";
export interface DiffContent {
  kind: "text" | "binary" | "limited";
  text: string;
  truncated: boolean;
}
