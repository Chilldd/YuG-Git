import { expect, test } from "nsh/test";
import type { CompactDirNode } from "../src/ui/fileTree";

function allFilePaths<T>(
  root: CompactDirNode<T>,
  getPath: (item: T) => string,
  flatten: typeof import("../src/ui/fileTree").flattenFileTree,
): string[] {
  return flatten(root, new Set())
    .filter((row) => row.kind === "file")
    .map((row) => (row.kind === "file" ? getPath(row.item) : ""));
}

function localeSorted(values: string[]): string[] {
  return [...values].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}

test("文件树名称排序与带选项的 localeCompare 保持一致且复用排序器", async () => {
  const realCollator = Intl.Collator;
  let constructed = 0;
  let compareCalls = 0;
  class SpyCollator {
    private readonly inner: Intl.Collator;
    constructor(locales?: string | string[], options?: Intl.CollatorOptions) {
      constructed += 1;
      this.inner = new realCollator(locales, options);
    }
    compare(a: string, b: string): number {
      compareCalls += 1;
      return this.inner.compare(a, b);
    }
  }
  Intl.Collator = SpyCollator as unknown as typeof Intl.Collator;
  let buildFileTree: typeof import("../src/ui/fileTree").buildFileTree;
  let flattenFileTree: typeof import("../src/ui/fileTree").flattenFileTree;
  try {
    ({ buildFileTree, flattenFileTree } = await import("../src/ui/fileTree"));
    expect(constructed).toBe(1);
  } finally {
    Intl.Collator = realCollator;
  }
  const flatItems = ["README.md", "readme.md", "中文.txt", "Äpfel.txt", "apple.txt", "Zebra.txt", "zebra.txt"];
  const flatRoot = buildFileTree(flatItems, (item) => item);
  expect(flatRoot.files.map((file) => file.name)).toEqual(localeSorted(flatItems));

  const nestedItems = [
    "中文目录/文件-二.txt",
    "中文目录/文件-一.txt",
    "src/z.ts",
    "src/a.ts",
    "src/nested/b.ts",
  ];
  const nestedRoot = buildFileTree(nestedItems, (item) => item);
  expect(nestedRoot.dirs.map((dir) => dir.name)).toEqual(localeSorted(["中文目录", "src"]));
  const chineseDir = nestedRoot.dirs.find((dir) => dir.name === "中文目录")!;
  expect(chineseDir.files.map((file) => file.name)).toEqual(localeSorted(["文件-二.txt", "文件-一.txt"]));
  const all = allFilePaths(nestedRoot, (item) => item, flattenFileTree);
  expect(all).toHaveLength(nestedItems.length);
  for (const path of nestedItems) expect(all).toContain(path);

  const paths = Array.from({ length: 2000 }, (_, index) => `dir-${index % 50}/file-${String(index).padStart(4, "0")}.ts`);
  const built = buildFileTree(paths, (item) => item);
  expect(built.dirs.length).toBe(50);
  expect(allFilePaths(built, (item) => item, flattenFileTree)).toHaveLength(2000);
  expect(compareCalls).toBeGreaterThan(0);
});

test("文件树压缩单子目录链并保持稳定排序平局顺序", async () => {
  const { buildFileTree } = await import("../src/ui/fileTree");
  const root = buildFileTree([
    "a/b/c/one.txt",
    "a/b/c/two.txt",
    "a/b/d/three.txt",
  ], (item) => item);
  expect(root.dirs).toHaveLength(1);
  expect(root.dirs[0]!.name).toBe("a/b");
  expect(root.dirs[0]!.dirs.map((dir) => dir.name)).toEqual(["c", "d"]);
  const tie = buildFileTree(["README.md", "readme.md"], (item) => item);
  expect(tie.files.map((file) => file.name)).toEqual(["README.md", "readme.md"]);
});
