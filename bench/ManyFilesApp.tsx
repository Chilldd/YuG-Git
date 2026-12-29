import { setLocale } from "nsh/i18n";
import { mount } from "nsh";
import { Shell } from "../src/app/Shell";
import { mockService } from "../src/services/mock/service";
import { installTheme } from "../src/design/theme";
import { succeeded } from "../src/contracts/result";
import type { GitService } from "../src/contracts/git";
import type { FileStatus } from "../src/contracts/overview";

const dirs = [
  "src/Domain/Bidding",
  "src/Application/Handlers",
  "src/Infrastructure/Persistence",
  "src/WebApi/Endpoints",
  "tests/Integration",
];
const extraPaths = Array.from({ length: 54 }, (_, i) => {
  const dir = dirs[i % dirs.length]!;
  const name = `ReviewWorkflow${String(i + 1).padStart(2, "0")}.cs`;
  return `${dir}/${name}`;
});
const extraStatuses: FileStatus[] = extraPaths.map((path) => ({
  path,
  originalPath: null,
  state: { kind: "changed", index: "unchanged", worktree: "modified" },
  kind: "regular",
  eligibility: { allowed: true, blockReason: null, reasonMessage: null },
}));
function patchFor(path: string) {
  const name = (path.split("/").pop() ?? "Generated").replace(".cs", "");
  return [
    `@@ -8,6 +8,8 @@ public sealed class ${name}`,
    `     public sealed class ${name}`,
    "     {",
    "-        public int Version => 1;",
    "+        public int Version => 2;",
    "+        public bool Ready => true;",
    "     }",
    `@@ -28,4 +30,5 @@ public sealed class ${name}`,
    "-        public string Status() => \"pending\";",
    "+        public string Status() => \"approved\";",
    "+        public bool Reviewed => true;",
    "     }",
  ].join("\n");
}
const base = mockService();
const service: GitService = {
  ...base,
  async overview(id) {
    const result = await base.overview(id);
    if (!result.ok) return result;
    return succeeded({
      ...result.value,
      files: [...result.value.files, ...extraStatuses],
      isClean: false,
    });
  },
  async fileDiff(id, path, comparison, fullContext) {
    if (extraPaths.includes(path)) {
      return succeeded({ kind: "text" as const, text: patchFor(path), truncated: false });
    }
    return base.fileDiff(id, path, comparison, fullContext);
  },
};
setLocale("zh-CN");
installTheme();
mount(() => <Shell service={service} />);
