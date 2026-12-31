import { delayedLoading, FadeLabel, interactionTransition, pulse } from "../ui/motion";
import { Text, View } from "nsh";
import { formatHeadSummary, type GitError } from "../contracts/git";
import {
  activeThemeId,
  border,
  diffFontRange,
  dim,
  fill,
  measure,
  palette as c,
  row,
  scaledDim,
  tabular,
  textToken,
  type ThemeId,
} from "../design/theme";
import { AheadBehindBadge, BrandLogo, Btn, Flyout, FocusableRow, Icon, SectionHeading, ThemePicker, themeLabels } from "../ui/controls";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { t } from "nsh/i18n";
import { shortcutLabel } from "../design/shortcuts";
import type { State } from "./state";

export function SidebarThemeControl(props: { s: State; collapsed?: () => boolean }) {
  const s = props.s;
  const themeMode = () => s.pref().theme;
  const resolvedTheme = () => activeThemeId();
  const themeIcon = () => (themeMode() === "system" ? "monitor" : themeMode() === "dark" ? "moon" : "sun");
  const themeLabel = () => (themeMode() === "system" ? t("system") : themeLabels[themeMode() as ThemeId]);
  const themeTooltip = () =>
    themeMode() === "system"
      ? `${t("theme")} · 跟随系统（当前${themeLabels[resolvedTheme()]}）`
      : `${t("theme")} · 当前${themeLabels[resolvedTheme()]}`;
  return (
    <Flyout
      label="主题选择"
      open={s.popup}
      id="theme"
      width={272}
      above
      trigger={
        <Btn
          id="themeTrigger"
          icon={themeIcon()}
          tip={themeTooltip()}
          accessibilityLabel={themeTooltip()}
          hasPopup
          expanded={s.popup() === "theme"}
          density="sm"
          style={{
            width: 28,
            height: 28,
            minHeight: 28,
            paddingHorizontal: 0,
            borderRadius: dim.radius,
          }}
        />
      }
    >
      <ThemePicker
        preference={themeMode}
        resolved={resolvedTheme}
        onSelect={(theme) => s.save({ theme })}
        onToggleSystem={() => {
          if (themeMode() === "system") s.save({ theme: resolvedTheme() });
          else s.save({ theme: "system" });
        }}
        onReset={() => s.save({ theme: "system" })}
      />
    </Flyout>
  );
}

export function SidebarSettingsControl(props: { s: State }) {
  const s = props.s;
  const layoutDisabled = () => !!s.initError() || !s.repo() || !!s.workspaceError();
  return (
    <Flyout
      label="设置与布局"
      open={s.popup}
      id="layout"
      width={244}
      above
      trigger={
        <Btn
          id="layoutTrigger"
          icon="settings"
          tip="设置、布局与快捷键"
          accessibilityLabel="设置与布局"
          hasPopup
          expanded={s.popup() === "layout"}
          density="sm"
          style={{
            width: 28,
            height: 28,
            minHeight: 28,
            paddingHorizontal: 0,
            borderRadius: dim.radius,
          }}
        />
      }
    >
      <View style={{ gap: 8 }}>
        <View style={{ gap: 4 }}>
          <Btn
            id="shortcutsTrigger"
            label={`快捷键参考（${shortcutLabel("shortcuts")}）`}
            size={12}
            density="item"
            style={{ justifyContent: "flex-start" }}
            onPress={() => {
              s.popup.set("");
              s.shortcutsOpen.set(true);
            }}
          />
          {s.externalToolsAvailable ? (
            <Btn
              id="externalToolsSettings"
              icon="terminal"
              label="外部工具配置…"
              size={12}
              density="item"
              style={{ justifyContent: "flex-start" }}
              onPress={() => s.popup.set("externalTools")}
            />
          ) : null}
        </View>
        <View style={{ height: 1, backgroundColor: c().line }} />
        <SectionHeading level={3} style={{ ...textToken("captionStrong", c().ink3), ...tabular, paddingHorizontal: 4 }}>
          代码字号（{s.codeFontSize()}px）
        </SectionHeading>
        <View style={{ ...row, gap: 4 }}>
          <Btn
            id="decreaseCodeFont"
            label="缩小"
            tip={`减小 Diff 代码字号（${shortcutLabel("codeFontDecrease")}）`}
            framed
            size={12}
            density="dense"
            disabled={s.codeFontSize() <= diffFontRange.min}
            style={fill}
            onPress={() => s.adjustCodeFontSize(-diffFontRange.step)}
          />
          <Btn
            id="increaseCodeFont"
            label="放大"
            tip={`增大 Diff 代码字号（${shortcutLabel("codeFontIncrease")}）`}
            framed
            size={12}
            density="dense"
            disabled={s.codeFontSize() >= diffFontRange.max}
            style={fill}
            onPress={() => s.adjustCodeFontSize(diffFontRange.step)}
          />
          <Btn
            id="resetCodeFont"
            label="重置"
            tip={`重置 Diff 代码默认字号（${shortcutLabel("codeFontReset")}）`}
            framed
            size={12}
            density="dense"
            disabled={s.codeFontSize() === diffFontRange.default}
            style={fill}
            onPress={() => s.resetCodeFontSize()}
          />
        </View>
        <View style={{ height: 1, backgroundColor: c().line }} />
        <SectionHeading level={3} style={{ ...textToken("captionStrong", c().ink3), ...tabular, paddingHorizontal: 4 }}>
          文件栏宽度（{s.left()}px）
        </SectionHeading>
        <View style={{ ...row, gap: 4 }}>
          <Btn
            id="narrowSidebar"
            label="收窄"
            tip={`减小文件栏宽度（${shortcutLabel("narrowSidebar")}）`}
            framed
            size={12}
            density="dense"
            disabled={layoutDisabled() || s.left() <= Math.round(s.minLeft())}
            style={fill}
            onPress={() => s.save({ left: Math.max(s.minLeft(), s.left() - 24) })}
          />
          <Btn
            id="widenSidebar"
            label="加宽"
            tip={`增大文件栏宽度（${shortcutLabel("widenSidebar")}）`}
            framed
            size={12}
            density="dense"
            disabled={layoutDisabled() || s.left() >= Math.round(s.maxLeft())}
            style={fill}
            onPress={() => s.save({ left: Math.min(s.maxLeft(), s.left() + 24) })}
          />
          <Btn
            id="resetSidebar"
            label="重置"
            tip={`重置分栏默认尺寸（${shortcutLabel("resetSidebar")}）`}
            framed
            size={12}
            density="dense"
            disabled={layoutDisabled()}
            style={fill}
            onPress={() => s.save({ left: dim.left, log: dim.log })}
          />
        </View>
      </View>
    </Flyout>
  );
}

export function Footer(props: { s: State }) {
  const s = props.s;
  const entry = () => s.settledRepoEntry();
  const repoLabel = () => (entry() ? s.displayName(entry()!) : "尚未打开仓库");
  const branchLabel = () =>
    formatHeadSummary(s.overview()?.head, !!s.repo(), s.skeleton(), !!s.workspaceError());
  const ab = () => s.overview()?.head.upstream?.aheadBehind ?? null;
  const needs = () => s.needsCount();
  const fileCount = () => s.overviewFiles().length;
  const chosenCount = () => s.chosen().length;
  const showLoadingDot = delayedLoading(() => s.loading());
  const dotError = () => !!(s.initError() || s.workspaceError() || s.noticeError());
  const dotActive = () => !!s.busy() || s.refreshing() || showLoadingDot();
  const dotColor = () =>
    dotError() ? c().dangerInk : dotActive() ? c().ink : s.repo() ? c().dotAccent : c().inkDisabled;
  return (
    <View
      testID="statusBar"
      style={{
        ...row,
        height: scaledDim.foot(),
        paddingHorizontal: 14,
        gap: 12,
        backgroundColor: c().statusBarBg,
        borderTopWidth: 1,
        borderColor: c().line,
        flexShrink: 0,
      }}
    >
      <View style={{ ...row, gap: 6, flexShrink: 0 }}>
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: dotColor(),
            ...interactionTransition("status", "background-color, opacity"),
            ...(dotActive() ? pulse("status") : {}),
          }}
        />
        <FadeLabel value={repoLabel()}>
          <Text style={{ ...textToken("statusBar", c().ink2), numberOfLines: 1 }}>
            {repoLabel()}
          </Text>
        </FadeLabel>
      </View>

      <If when={!!s.repo() && !s.workspaceError()}>
        <View style={{ ...row, gap: 5, flexShrink: 0 }}>
          <Icon name="branch" size={11} color={c().ink3} />
          <FadeLabel value={branchLabel()}>
            <Text style={{ ...textToken("statusBarStrong", c().ink), numberOfLines: 1 }}>
              {branchLabel()}
            </Text>
          </FadeLabel>
          <AheadBehindBadge ahead={ab()?.ahead} behind={ab()?.behind} />
        </View>

        <FocusableRow
          id="statusNeedsBtn"
          role="button"
          focusable
          accessibilityLabel={needs() > 0 ? `${needs()} 处需要处理，前往概览` : "工作区状态良好"}
          onPress={() => s.setTab("overview")}
          style={{
            ...row,
            gap: 4,
            paddingHorizontal: 6,
            height: 20,
            borderRadius: dim.radiusSm,
            flexShrink: 0,
            ...interactionTransition("hover", "background-color"),
          }}
          hoverStyle={{ backgroundColor: c().hover }}
        >
          <Icon
            name={needs() > 0 ? "warn" : "check"}
            size={11}
            color={needs() > 0 ? c().warnInk : c().successInk}
          />
          <Text
            style={{
              ...textToken("statusBarStrong", needs() > 0 ? c().warnInk : c().successInk),
              numberOfLines: 1,
            }}
          >
            {needs() > 0 ? `${needs()} 处待处理` : "状态良好"}
          </Text>
        </FocusableRow>
      </If>

      <View style={{ width: 1, height: 12, backgroundColor: c().line, flexShrink: 0 }} />
      <Text
        accessibilityLiveRegion="polite"
        style={{ ...fill, ...textToken("statusBar", c().ink3), numberOfLines: 1 }}
      >
        {s.status()}
      </Text>

      <If when={!!s.repo() && !s.workspaceError() && fileCount() > 0}>
        <FocusableRow
          id="statusChangesBtn"
          role="button"
          focusable
          accessibilityLabel={`${fileCount()} 个文件改动，已选 ${chosenCount()} 个`}
          onPress={() => s.setTab("changes")}
          style={{
            ...row,
            gap: 8,
            paddingHorizontal: 6,
            height: 20,
            borderRadius: dim.radiusSm,
            flexShrink: 0,
            ...interactionTransition("hover", "background-color"),
          }}
          hoverStyle={{ backgroundColor: c().hover }}
        >
          <Text style={{ ...textToken("statusBar", c().ink2), ...tabular, numberOfLines: 1 }}>
            {`${fileCount()} 个文件`}
          </Text>
          <Text style={{ ...textToken("statusBar", c().ink3), ...tabular, numberOfLines: 1 }}>
            {`已选 ${chosenCount()}`}
          </Text>
        </FocusableRow>
      </If>
    </View>
  );
}

export function ErrorPanel(props: {
  error: GitError;
  onRetry: () => void;
  retryLabel: string;
  onRelocate?: () => void;
  onRemove?: () => void;
}) {
  const showRaw = createDiagnosticsToggle(() => props.error);
  return (
    <View style={{ ...fill, alignItems: "center", justifyContent: "center", padding: 32 }}>
      <View
        role="alert"
        accessibilityLiveRegion="assertive"
        style={{
          width: 480,
          maxWidth: "100%",
          padding: 22,
          gap: 12,
          backgroundColor: c().surface,
          ...border(dim.radiusOverlay),
          borderColor: c().line,
        }}
      >
        <SectionHeading level={2} style={textToken("sectionTitle", c().ink)}>
          {props.error.operation}失败
        </SectionHeading>
        <Text style={textToken("body", c().ink2)}>{props.error.reason}</Text>
        {props.error.target ? (
          <Text style={{ ...textToken("mono", c().ink3), numberOfLines: 2 }}>{props.error.target}</Text>
        ) : null}
        {props.error.nextStep ? (
          <Text style={textToken("caption", c().ink3)}>{props.error.nextStep}</Text>
        ) : null}
        <View style={{ ...row, flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
          <Btn id="retryAction" main label={props.retryLabel} onPress={props.onRetry} />
          {props.onRelocate ? (
            <Btn
              id="relocateCurrent"
              framed
              label="重新定位…"
              style={{ backgroundColor: c().canvas }}
              onPress={props.onRelocate}
            />
          ) : null}
          {props.error.diagnostics ? (
            <Btn
              id="toggleErrorDiagnostics"
              framed
              label={showRaw() ? "收起原始输出" : "查看原始输出"}
              style={{ backgroundColor: c().canvas }}
              onPress={() => showRaw.set(!showRaw())}
            />
          ) : null}
          {props.onRemove ? (
            <Btn
              id="removeCurrent"
              framed
              label="从列表移除"
              color={c().delInk}
              style={{ backgroundColor: c().canvas }}
              onPress={props.onRemove}
            />
          ) : null}
        </View>
        <DiagnosticsBox open={showRaw()} text={props.error.diagnostics} />
      </View>
    </View>
  );
}

export function EmptyRepoPanel(props: { s: State }) {
  const s = props.s;
  return (
    <View style={{ ...fill, alignItems: "center", justifyContent: "center", gap: 12, padding: 36 }}>
      <BrandLogo size={36} color={c().accent} />
      <View style={{ width: 28, height: 1, backgroundColor: c().lineStrong, marginVertical: 2 }} />
      <SectionHeading level={2} style={textToken("pageTitle", c().ink)}>
        尚未打开本地 Git 仓库
      </SectionHeading>
      <Text style={{ ...textToken("body", c().ink3), maxWidth: measure.empty, textAlign: "center" }}>
        选择任意本地工作树目录或其子目录以开始查看状态
      </Text>
      <View style={{ ...row, paddingTop: 6, gap: 8 }}>
        <Btn
          id="emptyOpenRepo"
          main
          icon="plus"
          label="打开仓库…"
          density="lg"
          onPress={() => void s.pickAndOpenFolder()}
        />
        {s.cloneAvailable ? <Btn label="克隆仓库…" framed density="lg" disabled={!!s.busy()} onPress={s.requestClone} /> : null}
      </View>
    </View>
  );
}
