export interface Change {
  path?: string;
  originalPath?: string | null;
  dir: string;
  name: string;
  status: "M" | "A" | "D" | "R" | "C" | "T";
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

export function hasTextPatch(content: DiffContent): boolean {
  return content.kind === "text" && /^@@ /m.test(content.text);
}
