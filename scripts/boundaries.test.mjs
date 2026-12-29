import assert from "node:assert/strict";
import { test } from "node:test";
import { checkFileBoundaries } from "./boundaries.mjs";

const rejects = (path, source, message) => {
  assert.throws(() => checkFileBoundaries(path, source), message);
};

test("允许各层依赖范围内导入", () => {
  checkFileBoundaries("contracts/git.ts", 'import type { Change } from "./diff";');
  checkFileBoundaries("services/mock/service.ts", 'import type { Change } from "../../contracts/diff";');
  checkFileBoundaries("services/native/service.ts", 'import type { GitClient } from "yug-git-native";');
  checkFileBoundaries("ui/controls.tsx", 'import { palette } from "../design/theme";');
  checkFileBoundaries("features/History.tsx", 'import { Text } from "nsh";\nimport { palette } from "../design/theme";');
  checkFileBoundaries("app/state.ts", 'import { createCommit } from "./commit";\nimport type { Mode } from "../contracts/commit";');
});

test("允许业务视图以 import type 单行或多行引用应用状态", () => {
  checkFileBoundaries("features/History.tsx", 'import type { State } from "../app/state";');
  checkFileBoundaries(
    "features/History.tsx",
    'import type {\n  State,\n} from "../app/state";',
  );
});

test("禁止业务视图引用其他功能", () => {
  rejects("features/History.tsx", 'import { Diff } from "./Diff";', /页面组装/);
});

test("禁止应用状态依赖视图或同层壳层", () => {
  rejects("app/operations.ts", 'import { Diff } from "../features/Diff";', /应用状态不能依赖视图/);
  rejects("app/state.ts", 'import { Shell } from "./Shell";', /应用状态不能依赖同层视图/);
  rejects("app/state.ts", 'import { Shell } from "./Shell.tsx";', /应用状态不能依赖同层视图/);
  for (const view of [
    "ShellBanners",
    "ShellChrome",
    "ConfirmDialog",
    "DiffViews",
    "WorktreeViews",
  ]) {
    rejects("app/state.ts", `import { x } from "./${view}";`, /应用状态不能依赖同层视图/);
    rejects("app/operations.ts", `import { x } from "./${view}.tsx";`, /应用状态不能依赖同层视图/);
  }
});

test("禁止原生服务与模拟服务互相导入", () => {
  rejects("services/native/service.ts", 'import { mockService } from "../mock/service";', /原生服务不能依赖模拟服务/);
  rejects("services/mock/service.ts", 'import { nativeService } from "../native/service";', /模拟服务不能依赖原生服务/);
});

test("禁止业务视图以值导入方式引用应用状态", () => {
  rejects("features/History.tsx", 'import { State } from "../app/state";', /import type/);
  rejects("features/History.tsx", 'import {\n  State,\n} from "../app/state";', /import type/);
  rejects("features/History.tsx", 'import { type State } from "../app/state";', /import type/);
});

test("未声明依赖分层的文件给出明确错误", () => {
  rejects("root.ts", 'import { x } from "./other";', /未知分层/);
  rejects("scripts/tool.ts", 'import { x } from "./other";', /未知分层/);
});

test("忽略注释中的导入文本与字符串干扰", () => {
  checkFileBoundaries(
    "features/History.tsx",
    '// import { State } from "../app/state";\nimport type { State } from "../app/state";',
  );
  checkFileBoundaries(
    "app/state.ts",
    'const text = "import { Shell } from ./Shell";\nimport { signal } from "nsh";',
  );
});

test("禁止契约与基础层越权依赖", () => {
  rejects("contracts/git.ts", 'import { signal } from "nsh";', /不能依赖/);
  rejects("ui/controls.tsx", 'import { x } from "../contracts/git";', /不能依赖/);
  rejects("services/native/service.ts", 'import { GitClient } from "yug-git-native";', /不能依赖/);
});

test("功能目录内允许拆分组件，不能引用其他功能", () => {
  checkFileBoundaries("features/stash/Dialog.tsx", 'import { Panels } from "./Panels";');
  rejects("features/stash/Dialog.tsx", 'import { Diff } from "../Diff";', /页面组装/);
});

test("禁止应用层与功能层直接依赖 nsh/base", () => {
  checkFileBoundaries("ui/controls.tsx", 'import { ResizablePanel } from "nsh/base";');
  rejects("app/Shell.tsx", 'import { ResizablePanel } from "nsh/base";', /不能直接依赖 nsh\/base/);
  rejects("features/Diff.tsx", 'import { ResizablePanel } from "nsh/base";', /不能直接依赖 nsh\/base/);
});
