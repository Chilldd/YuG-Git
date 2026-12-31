import { Text, View } from "nsh";
import { t } from "nsh/i18n";
import {
  dim,
  palette as c,
  textToken,
  themeOrder,
  themes,
  type ThemeId,
} from "../design/theme";
import { Icon } from "./icons";
import { Btn, FocusableRow } from "./inputs";
import { interactionTransition } from "./motion";

export const themeLabels: Record<ThemeId, string> = {
  white: "白色",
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
  onReset?: () => void;
}) {
  const labelOf = (theme: ThemeId) => (theme === "white" ? t("white") : t("dark"));
  const descriptionOf = (theme: ThemeId) => (theme === "white" ? "极简纯白" : "深墨暗黑");
  const isSystem = () => p.preference() === "system";
  return (
    <View style={{ gap: 10 }}>
      <View style={{ gap: 2 }}>
        <Text style={textToken("sectionTitle", c().ink)}>{t("theme")}</Text>
        <Text style={textToken("caption", c().ink3)}>
          {isSystem()
            ? `${t("system")} · 当前${labelOf(p.resolved())}`
            : `固定为${labelOf(p.resolved())}`}
        </Text>
      </View>
      <View role="radiogroup" accessibilityLabel="主题外观" style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", gap: 8 }}>
          {themeOrder.map((theme) => {
            const selected = () => p.preference() === theme;
            return (
              <FocusableRow
                id={`themeOption-${theme}`}
                role="radio"
                focusable
                selected={selected()}
                accessibilityLabel={`${labelOf(theme)} ${descriptionOf(theme)}${selected() ? "，当前已选" : ""}`}
                accessibilityState={{ checked: selected(), selected: selected() }}
                onPress={() => p.onSelect(theme)}
                style={{
                  flex: 1,
                  padding: 6,
                  gap: 6,
                  alignItems: "center",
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
                <View style={{ flexDirection: "row", alignItems: "center", gap: 4, width: "100%", paddingHorizontal: 2 }}>
                  <Text
                    style={{
                      ...textToken(selected() ? "captionStrong" : "caption", selected() ? c().ink : c().ink2),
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
            paddingTop: 8,
            borderTopWidth: 1,
            borderTopColor: c().lineSoft,
          }}
        >
          <Btn
            id="themeFollowSystem"
            role="radio"
            label={isSystem() ? `${t("system")}（当前${labelOf(p.resolved())}）` : t("system")}
            icon="monitor"
            density="md"
            framed={!isSystem()}
            selected={isSystem()}
            accessibilityState={{ checked: isSystem(), selected: isSystem() }}
            accessibilityLabel={
              isSystem()
                ? `${t("system")}，当前${labelOf(p.resolved())}`
                : t("system")
            }
            style={{ width: "100%", justifyContent: "flex-start" }}
            onPress={() => {
              if (!isSystem()) p.onToggleSystem();
            }}
          />
        </View>
      </View>
      <Text style={textToken("caption", c().ink3)}>
        选择后立即生效；切换为「{t("system")}」将自动匹配操作系统深浅色。
      </Text>
    </View>
  );
}
