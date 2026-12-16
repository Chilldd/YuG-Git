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
  message: string;
  files: { path: string; originalPath?: string | null; action: string }[];
}
