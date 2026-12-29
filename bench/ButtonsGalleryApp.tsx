import { setLocale } from "nsh/i18n";
import { mount, signal, Text, View } from "nsh";
import {
  applyTheme,
  buttonTokens,
  dim,
  fill,
  font,
  installTheme,
  palette as c,
  row,
  scaledControlHeight,
} from "../src/design/theme";
import type { ThemeId } from "../src/design/palettes";
import { Btn, Icon, Segmented } from "../src/ui/controls";
import type { IconName } from "../src/ui/icons";

setLocale("zh-CN");
installTheme();

function Card(props: { title: string; children: unknown }) {
  return (
    <View
      style={{
        backgroundColor: c().surfaceElevated,
        borderRadius: dim.radiusMd,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().line,
        padding: 16,
        gap: 12,
      }}
    >
      <Text style={{ ...font(12, c().ink3), fontWeight: 600, letterSpacing: 0.3 }}>{props.title}</Text>
      {props.children as never}
    </View>
  );
}

function Slot(props: { caption: string; children: unknown }) {
  return (
    <View style={{ alignItems: "center", gap: 5, minWidth: 92 }}>
      {props.children as never}
      <Text style={{ ...font(10.5, c().ink3) }}>{props.caption}</Text>
    </View>
  );
}

function Row(props: { children: unknown; gap?: number }) {
  return (
    <View style={{ ...row, gap: props.gap ?? buttonTokens.groupGap, flexWrap: "wrap", alignItems: "center" }}>
      {props.children as never}
    </View>
  );
}

mount(() => {
  const theme = signal<ThemeId>("white");
  const segmented = signal(0);
  const toggled = signal(true);
  const iconButtons: IconName[] = ["search", "up", "down", "left", "right", "expand", "wrap", "commit", "check", "refresh", "more", "undo", "document"];
  const switchTheme = (next: ThemeId) => {
    applyTheme(next);
    theme.set(next);
  };
  return (
    <View style={{ ...fill, backgroundColor: c().canvas, padding: 24, gap: 14 }}>
      <View style={{ ...row, alignItems: "center", gap: 12 }}>
        <Text style={{ ...font(18, c().ink), fontWeight: 600 }}>按钮与工具栏 · 状态总览</Text>
        <View style={fill} />
        {(["white", "warm", "dark"] as const).map((name) => (
          <Btn
            id={"g-theme-" + name}
            label={name === "white" ? "White" : name === "warm" ? "Warm" : "Dark"}
            density="sm"
            size={12}
            selected={theme() === name}
            pressed={theme() === name}
            onPress={() => switchTheme(name)}
          />
        ))}
      </View>

      <Card title="类型与状态 · Primary / Secondary / Ghost / Toggle / Danger / Disabled / Loading">
        <Row gap={10}>
          <Slot caption="Focus">
            <Btn id="g-focus" framed icon="search" label="搜索" density="sm" />
          </Slot>
          <Slot caption="Primary">
            <Btn id="g-primary" main icon="check" label="确认审阅" density="sm" />
          </Slot>
          <Slot caption="Secondary">
            <Btn id="g-secondary" framed icon="expand" label="完整上下文" density="sm" />
          </Slot>
          <Slot caption="Ghost">
            <Btn id="g-ghost" icon="wrap" label="换行" density="sm" />
          </Slot>
          <Slot caption="Toggle off">
            <Btn id="g-toggle-off" icon="split" label="并排" density="sm" />
          </Slot>
          <Slot caption="Toggle on (Active)">
            <Btn
              id="g-toggle-on"
              icon="unified"
              label="统一"
              density="sm"
              selected={toggled()}
              pressed={toggled()}
              onPress={() => toggled.set(!toggled())}
            />
          </Slot>
          <Slot caption="Danger">
            <Btn id="g-danger" danger icon="trash" label="撤销改动" density="sm" />
          </Slot>
          <Slot caption="Disabled Secondary">
            <Btn id="g-disabled-framed" framed disabled icon="expand" label="完整上下文" density="sm" />
          </Slot>
          <Slot caption="Disabled Ghost">
            <Btn id="g-disabled-ghost" disabled icon="wrap" label="换行" density="sm" />
          </Slot>
          <Slot caption="Loading Primary">
            <Btn id="g-loading-primary" main busy disabled icon="refresh" label="正在提交…" density="sm" />
          </Slot>
          <Slot caption="Loading Secondary">
            <Btn id="g-loading-secondary" framed busy disabled icon="refresh" label="正在审阅…" density="sm" />
          </Slot>
          <Slot caption="Loading Ghost">
            <Btn id="g-loading-ghost" busy disabled icon="refresh" label="刷新中" density="sm" />
          </Slot>
        </Row>
      </Card>

      <Card title="Hover / 交互反馈（由真实鼠标悬停触发）">
        <Row gap={10}>
          <Slot caption="Hover Primary">
            <Btn id="g-hover-primary" main icon="check" label="确认审阅" density="sm" />
          </Slot>
          <Slot caption="Hover Secondary">
            <Btn id="g-hover-secondary" framed icon="expand" label="完整上下文" density="sm" />
          </Slot>
          <Slot caption="Hover Ghost">
            <Btn id="g-hover-ghost" icon="wrap" label="换行" density="sm" />
          </Slot>
          <Slot caption="Hover Toggle">
            <Btn id="g-hover-toggle" icon="split" label="并排" density="sm" />
          </Slot>
          <Slot caption="Selected Active">
            <Btn id="g-active" icon="unified" label="统一" density="sm" selected pressed />
          </Slot>
          <Slot caption="Hover Danger">
            <Btn id="g-hover-danger" danger icon="trash" label="撤销改动" density="sm" />
          </Slot>
        </Row>
      </Card>

      <Card title="尺寸、图标与复合控件">
        <Row gap={8}>
          <Slot caption="xs 24">
            <Btn id="g-xs" density="xs" size={11} label="按钮" />
          </Slot>
          <Slot caption="dense 24">
            <Btn id="g-dense" density="dense" size={11.5} label="按钮" />
          </Slot>
          <Slot caption="sm 26">
            <Btn id="g-sm" density="sm" size={12} label="按钮" />
          </Slot>
          <Slot caption="md 28">
            <Btn id="g-md" density="md" size={12.5} label="按钮" />
          </Slot>
          <Slot caption="lg 32">
            <Btn id="g-lg" density="lg" size={13} label="按钮" />
          </Slot>
          <Slot caption="图标按钮 26">
            <Btn id="g-icon" icon="more" density="sm" accessibilityLabel="更多操作" />
          </Slot>
          <Slot caption="下拉">
            <Btn id="g-dropdown" icon="down" label="更多提交方式" density="sm" size={12} />
          </Slot>
          <Slot caption="计数">
            <Btn id="g-count" icon="pull" density="sm" size={12}>
              <Text style={{ ...font(12, c().accent), fontWeight: 600 }}>2</Text>
            </Btn>
          </Slot>
          <Slot caption="Segmented">
            <Segmented
              options={[
                { icon: "split", accessibilityLabel: "并排" },
                { icon: "unified", accessibilityLabel: "统一" },
              ]}
              active={segmented()}
              onSelect={(index) => segmented.set(index)}
              accessibilityLabel="比较范围"
            />
          </Slot>
          <Slot caption="文字 Segmented">
            <Segmented options={["改动", "历史"]} active={segmented()} onSelect={(index) => segmented.set(index)} />
          </Slot>
        </Row>
      </Card>

      <Card title="工具栏节奏 · 图标一致性（14px）">
        <View
          style={{
            ...row,
            height: dim.bar,
            gap: 4,
            paddingHorizontal: 10,
            borderRadius: dim.radiusMd,
            backgroundColor: c().toolbarBg,
            borderWidth: 1,
            borderColor: c().lineSoft,
          }}
        >
          <Btn id="g-search" icon="search" density="sm" onPress={() => undefined} accessibilityLabel="搜索" />
          <Btn id="g-prev" icon="left" density="sm" style={{ width: scaledControlHeight("sm"), paddingHorizontal: 0 }} accessibilityLabel="上一个" />
          <Text style={{ ...font(12, c().ink3), fontWeight: 500, paddingHorizontal: 2 }}>1/6</Text>
          <Btn id="g-next" icon="right" density="sm" style={{ width: scaledControlHeight("sm"), paddingHorizontal: 0 }} accessibilityLabel="下一个" />
          <View style={{ width: 1, height: 14, backgroundColor: c().lineSoft, marginHorizontal: 4 }} />
          {iconButtons.map((name) => (
            <View
              style={{
                width: 26,
                height: 26,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: dim.radiusSm,
              }}
            >
              <Icon name={name} size={14} color={c().ink2} />
            </View>
          ))}
        </View>
      </Card>
    </View>
  );
});
