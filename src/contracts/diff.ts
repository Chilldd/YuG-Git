export interface Change {
  dir: string;
  name: string;
  status: "M" | "A" | "D";
  checked: boolean;
  patch: string;
  expandedPatch?: string;
}

export const pathOf = (f: Change) => f.dir + "/" + f.name;
