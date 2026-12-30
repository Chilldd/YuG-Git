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
import { BrandLogo, Btn, Flyout, Icon, SectionHeading, ThemePicker, themeLabels } from "../ui/controls";
import { createDiagnosticsToggle, DiagnosticsBox } from "../ui/diagnostics";
import { t } from "nsh/i18n";
import { shortcutLabel } from "../design/shortcuts";
import type { State } from "./state";

function footerHeadLabel(s: State): string {
  const entry = s.settledRepoEntry();
  if (!entry) return "尚未打开仓库";
  const name = s.displayName(entry);
  const summary = formatHeadSummary(s.overview()?.head, !!s.repo(), s.skeleton(), !!s.workspaceError());
  return `${name} · ${summary}`;
}

export function Footer(props: { s: State }) {
  const s = props.s;
  const themeMode = () => s.pref().theme;
  const resolvedTheme = () => activeThemeId();
  const themeIcon = () => (themeMode() === "system" ? "monitor" : themeMode() === "dark" ? "moon" : "sun");
  const themeLabel = () => (themeMode() === "system" ? t("system") : themeLabels[themeMode() as ThemeId]);
  const themeTooltip = () =>
    themeMode() === "system"
      ? `${t("theme")} · 跟随系统（当前${themeLabels[resolvedTheme()]}）`
      : `${t("theme")} · 当前${themeLabels[resolvedTheme()]}`;
  const layoutDisabled = () => !!s.initError() || !s.repo() || !!s.workspaceError();
  const showLoadingDot = delayedLoading(() => s.loading());
  const dotError = () => !!(s.initError() || s.workspaceError() || s.noticeError());
  const dotActive = () => !!s.busy() || s.refreshing() || showLoadingDot();
  const dotColor = () =>
    dotError() ? c().dangerInk : dotActive() ? c().accent : s.repo() ? c().dotAccent : c().inkDisabled;
  return (
    <View
      style={{
        ...row,
        height: scaledDim.foot(),
        paddingHorizontal: dim.barInset,
        gap: 8,
        backgroundColor: c().toolbarBg,
        borderTopWidth: 1,
        borderColor: c().line,
      }}
    >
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
      <View style={{ ...row, ...fill, gap: 8 }}>
        <FadeLabel
          value={footerHeadLabel(s)}
          style={{ flexShrink: 1, minWidth: 0, maxWidth: "42%" }}
        >
          <Text
            style={{ ...textToken("statusBarStrong", c().ink2), numberOfLines: 1 }}
          >
            {footerHeadLabel(s)}
          </Text>
        </FadeLabel>
        <View style={{ width: 1, height: 12, backgroundColor: c().line, flexShrink: 0 }} />
        <Text
          accessibilityLiveRegion="polite"
          style={{ ...fill, ...textToken("statusBar", c().ink2), numberOfLines: 1 }}
        >
          {s.status()}
        </Text>
      </View>
      <View style={{ width: 1, height: 12, backgroundColor: c().line, flexShrink: 0 }} />
      <Btn
        id="shortcutsTrigger"
        label="快捷键"
        tip={`打开快捷键参考（${shortcutLabel("shortcuts")}）`}
        size={12}
        density="xs"
        onPress={() => s.shortcutsOpen.set(true)}
      />
      {s.externalToolsAvailable ? <Btn id="externalToolsSettings" label="外部工具" density="xs" size={12} onPress={() => s.popup.set("externalTools")} /> : null}
      <View style={{ width: 1, height: 12, backgroundColor: c().line, flexShrink: 0 }} />
      <Flyout
        label="界面布局"
        open={s.popup}
        id="layout"
        width={216}
        end
        above
        trigger={
          <Btn
            id="layoutTrigger"
            label="布局"
            tip={layoutDisabled() ? "打开仓库后可调整分栏尺寸" : undefined}
            disabled={layoutDisabled()}
            hasPopup
            expanded={s.popup() === "layout"}
            size={12}
            density="xs"
          />
        }
      >
        <View style={{ gap: 6 }}>
          <SectionHeading level={3} style={{ ...textToken("captionStrong", c().ink3), ...tabular, paddingHorizontal: 4 }}>
            侧栏宽度（{s.left()}px）
          </SectionHeading>
          <View style={{ ...row, gap: 4 }}>
            <Btn
              id="narrowSidebar"
              label="收窄"
              tip={`减小侧边栏宽度（${shortcutLabel("narrowSidebar")}）`}
              framed
              size={12}
              density="dense"
              disabled={s.left() <= Math.round(s.minLeft())}
              style={fill}
              onPress={() => s.save({ left: Math.max(s.minLeft(), s.left() - 24) })}
            />
            <Btn
              id="widenSidebar"
              label="加宽"
              tip={`增大侧边栏宽度（${shortcutLabel("widenSidebar")}）`}
              framed
              size={12}
              density="dense"
              disabled={s.left() >= Math.round(s.maxLeft())}
              style={fill}
              onPress={() => s.save({ left: Math.min(s.maxLeft(), s.left() + 24) })}
            />
            <Btn
              id="resetSidebar"
              label="重置"
              tip={`重置侧边栏默认宽度（${shortcutLabel("resetSidebar")}）`}
              framed
              size={12}
              density="dense"
              style={fill}
              onPress={() => s.save({ left: dim.left })}
            />
          </View>
          <View style={{ height: 1, backgroundColor: c().line, marginVertical: 2 }} />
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
          {s.history() ? (
            <>
              <View style={{ height: 1, backgroundColor: c().line, marginVertical: 2 }} />
              <SectionHeading level={3} style={{ ...textToken("captionStrong", c().ink3), ...tabular, paddingHorizontal: 4 }}>
                历史列表高度（{s.log()}px）
              </SectionHeading>
              <View style={{ ...row, gap: 4 }}>
                <Btn
                  id="shrinkHistoryPane"
                  label="降低"
                  tip="减小历史列表高度"
                  framed
                  size={12}
                  density="dense"
                  disabled={s.log() <= 140}
                  style={fill}
                  onPress={() => s.save({ log: Math.max(140, s.log() - 24) })}
                />
                <Btn
                  id="growHistoryPane"
                  label="增高"
                  tip="增大历史列表高度"
                  framed
                  size={12}
                  density="dense"
                  disabled={s.log() >= Math.round(s.maxLog())}
                  style={fill}
                  onPress={() => s.save({ log: Math.min(s.maxLog(), s.log() + 24) })}
                />
                <Btn
                  id="resetHistoryPane"
                  label="重置"
                  tip="重置历史列表默认高度"
                  framed
                  size={12}
                  density="dense"
                  style={fill}
                  onPress={() => s.save({ log: dim.log })}
                />
              </View>
            </>
          ) : null}
        </View>
      </Flyout>
      <View style={{ width: 1, height: 12, backgroundColor: c().line, flexShrink: 0 }} />
      <Flyout
        label="主题选择"
        open={s.popup}
        id="theme"
        width={336}
        end
        above
        trigger={
          <Btn
            id="themeTrigger"
            icon={themeIcon()}
            label={themeLabel()}
            accessibilityLabel={themeTooltip()}
            hasPopup
            expanded={s.popup() === "theme"}
            size={12}
            density="xs"
            style={{ gap: 4 }}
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
