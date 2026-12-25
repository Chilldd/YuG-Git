import { scalePx } from "../design/theme";

export const TREE_BASE_PAD = 8;
export const TREE_INDENT_STEP = 14;
export const treeRow = { height: 28, marginBottom: 0 };
export const flatRow = { height: 52, marginBottom: 2 };
export const scaledTreeRow = () => ({ height: scalePx(treeRow.height), marginBottom: treeRow.marginBottom });
export const scaledFlatRow = () => ({ height: scalePx(flatRow.height), marginBottom: flatRow.marginBottom });

export type TreeDirNode<T> = {
  key: string;
  name: string;
  dirs: Map<string, TreeDirNode<T>>;
  files: { key: string; name: string; item: T }[];
};

export type CompactDirNode<T> = {
  key: string;
  name: string;
  dirs: CompactDirNode<T>[];
  files: { key: string; name: string; item: T }[];
};

export type TreeRow<T> =
  | { kind: "dir"; key: string; name: string; depth: number; collapsed: boolean }
  | { kind: "file"; key: string; name: string; depth: number; item: T };

const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

function asciiAlnumFold(code: number): number {
  if (code >= 48 && code <= 57) return code; // 0-9
  if (code >= 65 && code <= 90) return code + 32; // A-Z -> a-z
  if (code >= 97 && code <= 122) return code; // a-z
  return -1;
}

function compareNames(a: string, b: string): number {
  if (a === b) return 0;
  const minLen = a.length < b.length ? a.length : b.length;
  for (let i = 0; i < minLen; i += 1) {
    const ca = a.charCodeAt(i);
    const cb = b.charCodeAt(i);
    if (ca === cb) continue;
    const fa = asciiAlnumFold(ca);
    const fb = asciiAlnumFold(cb);
    if (fa < 0 || fb < 0) return nameCollator.compare(a, b);
    if (fa !== fb) return fa < fb ? -1 : 1;
  }
  return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
}

function compactDir<T>(node: TreeDirNode<T>, isRoot: boolean): CompactDirNode<T> {
  const dirs = [...node.dirs.values()]
    .map((child) => compactDir(child, false))
    .sort((a, b) => compareNames(a.name, b.name));
  const files = [...node.files].sort((a, b) => compareNames(a.name, b.name));

  if (!isRoot && files.length === 0 && dirs.length === 1) {
    const only = dirs[0]!;
    return {
      key: only.key,
      name: `${node.name}/${only.name}`,
      dirs: only.dirs,
      files: only.files,
    };
  }

  return { key: node.key, name: node.name, dirs, files };
}

export function buildFileTree<T>(items: T[], getPath: (item: T) => string): CompactDirNode<T> {
  const root: TreeDirNode<T> = { key: "", name: "", dirs: new Map(), files: [] };

  for (const item of items) {
    const fullPath = getPath(item);
    const parts = fullPath.split("/").filter(Boolean);
    if (parts.length <= 1) {
      root.files.push({ key: fullPath, name: parts[0] ?? fullPath, item });
      continue;
    }

    let cursor = root;
    let prefix = "";
    for (let i = 0; i < parts.length - 1; i++) {
      const seg = parts[i]!;
      prefix = prefix ? `${prefix}/${seg}` : seg;
      let next = cursor.dirs.get(seg);
      if (!next) {
        next = { key: prefix, name: seg, dirs: new Map(), files: [] };
        cursor.dirs.set(seg, next);
      }
      cursor = next;
    }
    cursor.files.push({ key: fullPath, name: parts[parts.length - 1]!, item });
  }

  return compactDir(root, true);
}

export function flattenFileTree<T>(root: CompactDirNode<T>, collapsed: ReadonlySet<string>): TreeRow<T>[] {
  const rows: TreeRow<T>[] = [];

  function walk(node: CompactDirNode<T>, depth: number) {
    for (const dir of node.dirs) {
      const isCollapsed = collapsed.has(dir.key);
      rows.push({ kind: "dir", key: dir.key, name: dir.name, depth, collapsed: isCollapsed });
      if (!isCollapsed) walk(dir, depth + 1);
    }
    for (const file of node.files) {
      rows.push({ kind: "file", key: file.key, name: file.name, depth, item: file.item });
    }
  }

  walk(root, 0);
  return rows;
}
