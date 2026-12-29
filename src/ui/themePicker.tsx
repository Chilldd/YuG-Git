import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  dim,
  font,
  palette as c,
  themeOrder,
  themes,
  type ThemeId,
} from "../design/theme";
import { Icon } from "./icons";
import { Btn, FocusableRow } from "./inputs";
import { interactionTransition } from "./motion";

export const themeLabels: Record<ThemeId, string> = {
  white: "白色",
  warm: "暖色",
  dark: "深色",
};

function ThemePreview(p: { theme: ThemeId }) {
  const p0 = themes[p.theme];
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 88,
        height: 56,
        borderRadius: dim.radiusXs,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: p0.line,
        backgroundColor: p0.windowBg,
        overflow: "hidden",
      }}
    >
      <View style={{ flexDirection: "row", flex: 1 }}>
        <View
          style={{
            width: 24,
            paddingHorizontal: 4,
            paddingTop: 5,
            gap: 4,
            backgroundColor: p0.sidebarBg,
            borderRightWidth: 1,
            borderRightColor: p0.lineSoft,
          }}
        >
          <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: p0.accent }} />
          <View style={{ height: 3, width: "88%", borderRadius: 1, backgroundColor: p0.selected }} />
          <View style={{ height: 3, width: "72%", borderRadius: 1, backgroundColor: p0.hover }} />
          <View style={{ height: 3, width: "82%", borderRadius: 1, backgroundColor: p0.hover }} />
        </View>
        <View style={{ flex: 1, backgroundColor: p0.contentBg }}>
          <View
            style={{
              height: 10,
              paddingHorizontal: 4,
              flexDirection: "row",
              alignItems: "center",
              gap: 3,
              backgroundColor: p0.toolbarBg,
              borderBottomWidth: 1,
              borderBottomColor: p0.lineSoft,
            }}
          >
            <View style={{ height: 3, width: 22, borderRadius: 1, backgroundColor: p0.ink2 }} />
            <View style={{ height: 3, width: 12, borderRadius: 1, backgroundColor: p0.line }} />
          </View>
          <View style={{ paddingHorizontal: 4, paddingTop: 4, gap: 3 }}>
            <View style={{ flexDirection: "row", gap: 3, alignItems: "center" }}>
              <View style={{ height: 3, width: 34, borderRadius: 1, backgroundColor: p0.ink2 }} />
              <View style={{ height: 3, width: 12, borderRadius: 1, backgroundColor: p0.ink3 }} />
            </View>
            <View
              style={{
                height: 9,
                borderRadius: 2,
                backgroundColor: p0.diffAddedLine,
                borderLeftWidth: 2,
                borderLeftColor: p0.diffAddedIndicator,
                justifyContent: "center",
                paddingLeft: 3,
              }}
            >
              <View style={{ height: 3, width: 28, borderRadius: 1, backgroundColor: p0.diffAddedWord }} />
            </View>
            <View
              style={{
                height: 9,
                borderRadius: 2,
                backgroundColor: p0.diffDeletedLine,
                borderLeftWidth: 2,
                borderLeftColor: p0.diffDeletedIndicator,
                justifyContent: "center",
                paddingLeft: 3,
              }}
            >
              <View style={{ height: 3, width: 22, borderRadius: 1, backgroundColor: p0.diffDeletedWord }} />
            </View>
            <View style={{ height: 3, width: "64%", borderRadius: 1, backgroundColor: p0.ink3 }} />
          </View>
        </View>
      </View>
    </View>
  );
}

export function ThemePicker(p: {
  preference: () => "system" | ThemeId;
  resolved: () => ThemeId;
  onSelect: (theme: ThemeId) => void;
  onToggleSystem: () => void;
  onReset: () => void;
}) {
  const labelOf = (theme: ThemeId) =>
    theme === "white" ? t("white") : theme === "warm" ? t("warm") : t("dark");
  const descriptionOf = (theme: ThemeId) =>
    theme === "white" ? "纯净中性" : theme === "warm" ? "暖纸白" : "石墨深色";
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ ...font(12.5, c().ink, "ui"), fontWeight: 600 }}>{t("theme")}</Text>
        <Text style={{ ...font(11, c().ink3, "ui") }}>
          {p.preference() === "system"
            ? `${t("system")} · 当前${labelOf(p.resolved())}`
            : `当前${labelOf(p.resolved())}`}
        </Text>
      </View>
      <View style={{ flexDirection: "row", gap: 6 }}>
        {themeOrder.map((theme) => {
          const selected = () => p.resolved() === theme;
          return (
            <FocusableRow
              id={`themeOption-${theme}`}
              role="radio"
              focusable
              selected={selected()}
              accessibilityLabel={`${labelOf(theme)} ${descriptionOf(theme)}${selected() ? "，当前主题" : ""}`}
              accessibilityState={{ checked: selected(), selected: selected() }}
              onPress={() => p.onSelect(theme)}
              style={{
                width: 96,
                padding: 4,
                gap: 4,
                borderRadius: dim.radiusMd,
                borderCurve: "continuous",
                borderWidth: selected() ? 2 : 1,
                borderColor: selected() ? c().accent : c().line,
                backgroundColor: selected() ? c().selectedSoft : "transparent",
                ...interactionTransition("hover", "background-color, border-color"),
              }}
              hoverStyle={{ backgroundColor: selected() ? c().selectedSoft : c().hover }}
            >
              <ThemePreview theme={theme} />
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 2 }}>
                <Text
                  style={{
                    ...font(11.5, selected() ? c().ink : c().ink2, "ui"),
                    fontWeight: selected() ? 600 : 500,
                    flex: 1,
                    numberOfLines: 1,
                  }}
                >
                  {labelOf(theme)}
                </Text>
                {selected() ? <Icon name="check" size={10} color={c().accent} /> : null}
              </View>
            </FocusableRow>
          );
        })}
      </View>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingTop: 8,
          borderTopWidth: 1,
          borderTopColor: c().lineSoft,
        }}
      >
        <Btn
          id="themeFollowSystem"
          label={t("system")}
          icon="monitor"
          density="sm"
          selected={p.preference() === "system"}
          pressed={p.preference() === "system"}
          accessibilityLabel={
            p.preference() === "system"
              ? `${t("system")}，当前${labelOf(p.resolved())}`
              : t("system")
          }
          style={{ paddingHorizontal: 8 }}
          onPress={p.onToggleSystem}
        />
        <View style={{ flex: 1 }} />
        <Btn
          id="themeResetDefault"
          label="恢复默认"
          tip="恢复默认主题（跟随系统）"
          density="sm"
          framed
          style={{ paddingHorizontal: 8 }}
          onPress={p.onReset}
        />
      </View>
      <Text style={{ ...font(10.5, c().ink3, "ui") }}>
        选择主题后立即生效；再次点击底部的系统按钮可恢复跟随系统
      </Text>
    </View>
  );
}
