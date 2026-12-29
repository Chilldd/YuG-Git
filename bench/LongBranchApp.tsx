import { setLocale } from "nsh/i18n";
import { mount } from "nsh";
import { Shell } from "../src/app/Shell";
import { mockService } from "../src/services/mock/service";
import { installTheme } from "../src/design/theme";
import { succeeded } from "../src/contracts/result";
import type { GitService } from "../src/contracts/git";

const LONG_BRANCH = "feature/toolbar-polish";
const base = mockService();
const service: GitService = {
  ...base,
  async overview(id) {
    const result = await base.overview(id);
    if (!result.ok) return result;
    return succeeded({
      ...result.value,
      head: { ...result.value.head, kind: "branch" as const, branch: LONG_BRANCH },
      branches: result.value.branches.map((branch) =>
        branch.isCurrent ? { ...branch, name: LONG_BRANCH } : branch,
      ),
    });
  },
};
setLocale("zh-CN");
installTheme();
mount(() => <Shell service={service} />);

