import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { installTheme } from "../src/design/theme";
import { Btn } from "../src/ui/controls";
import {
  createDialogMotion,
  createFadeMotion,
  createSlidingBar,
  createSlidingIndicator,
  motionDuration,
  motionOpacity,
  type HorizontalRect,
} from "../src/ui/motion";

installTheme();

function MotionHarnessApp() {
  const reduced = signal(false);
  const tabKey = signal("a");
  const tabRect = signal<HorizontalRect | undefined>({ x: 0, width: 60 });
  const barIndex = signal(0);
  const label = signal("1/6");
  const fadeKey = signal("detail:a");
  const fadeReady = signal(true);
  const dialogOpen = signal(false);
  const snapshot = signal("");

  const indicator = createSlidingIndicator({
    key: tabKey,
    rect: tabRect,
    spring: "underline",
    baseWidth: () => 100,
    animate: () => true,
    reduced,
  });
  const bar = createSlidingBar({
    index: barIndex,
    rowHeight: () => 38,
    inset: () => 8,
    reduced,
  });
  const labelMotion = createFadeMotion({
    value: label,
    duration: motionDuration.label,
    startOpacity: motionOpacity.labelStart,
    reduced,
  });
  const fadeMotion = createFadeMotion({
    value: fadeKey,
    ready: fadeReady,
    reduced,
  });
  const header = createFadeMotion({
    value: fadeKey,
    tab: tabKey,
    duration: motionDuration.repository,
    startOpacity: motionOpacity.headingStart,
    reduced,
  });
  const dialogMotion = createDialogMotion({
    open: dialogOpen,
    reduced,
  });

  async function sample() {
    const [
      indX,
      indScaleX,
      barY,
      labelOpacity,
      labelY,
      fadeOpacity,
      headerX,
      headerOpacity,
      dialogOpacity,
      dialogY,
      dialogScale,
    ] = await Promise.all([
      indicator.x.getValue(),
      indicator.scaleX.getValue(),
      bar.y.getValue(),
      labelMotion.opacity.getValue(),
      labelMotion.translateY.getValue(),
      fadeMotion.opacity.getValue(),
      header.translateX.getValue(),
      header.opacity.getValue(),
      dialogMotion.opacity.getValue(),
      dialogMotion.translateY.getValue(),
      dialogMotion.scale.getValue(),
    ]);
    snapshot.set(
      JSON.stringify({
        indX,
        indScaleX,
        barY,
        labelOpacity,
        labelY,
        fadeOpacity,
        headerX,
        headerOpacity,
        dialogOpacity,
        dialogY,
        dialogScale,
      }),
    );
  }

  return (
    <View style={{ flex: 1, padding: 12, gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
        <Btn
          id="tabPending"
          label="pending"
          onPress={() => {
            tabRect.set(undefined);
            tabKey.set("b");
          }}
        />
        <Btn
          id="tabToB"
          label="tabB"
          onPress={() => {
            tabKey.set("b");
            tabRect.set({ x: 120, width: 80 });
          }}
        />
        <Btn
          id="tabDupRect"
          label="dupRect"
          onPress={() => {
            tabRect.set({ x: 120, width: 80 });
            tabRect.set({ x: 120.1, width: 80.1 });
            tabRect.set({ x: 119.9, width: 79.9 });
          }}
        />
        <Btn
          id="tabToC"
          label="tabC"
          onPress={() => {
            tabKey.set("c");
            tabRect.set({ x: 240, width: 70 });
          }}
        />
        <Btn
          id="tabResizeSameKey"
          label="resize"
          onPress={() => {
            tabRect.set({ x: 180, width: 90 });
          }}
        />
        <Btn id="barTo5" label="bar5" onPress={() => barIndex.set(5)} />
        <Btn
          id="labelNext"
          label="labelNext"
          onPress={() => {
            const cur = Number(label().split("/")[0] || "1");
            label.set(`${cur + 1}/6`);
          }}
        />
        <Btn id="fadeWait" label="wait" onPress={() => fadeReady.set(false)} />
        <Btn id="fadeReady" label="ready" onPress={() => fadeReady.set(true)} />
        <Btn
          id="fadeNext"
          label="fadeNext"
          onPress={() => {
            fadeKey.set(fadeKey() === "detail:a" ? "detail:b" : fadeKey() === "detail:b" ? "detail:c" : "detail:d");
          }}
        />
        <Btn id="dialogOpen" label="openDlg" onPress={() => dialogOpen.set(true)} />
        <Btn id="dialogClose" label="closeDlg" onPress={() => dialogOpen.set(false)} />
        <Btn id="reducedOn" label="redOn" onPress={() => reduced.set(true)} />
        <Btn id="reducedOff" label="redOff" onPress={() => reduced.set(false)} />
        <Btn id="sample" label="sample" onPress={() => void sample()} />
      </View>

      <View testID="indicatorProbe" style={{ width: 100, height: 2, ...indicator.style }} />
      <View testID="barProbe" style={{ width: 3, height: 22, ...bar.style }} />
      <View testID="labelProbe" style={labelMotion.style}>
        <Text>{label()}</Text>
      </View>
      <View testID="fadeProbe" style={fadeMotion.style}>
        <Text>{fadeKey()}</Text>
      </View>
      <View testID="headerProbe" style={header.style}>
        <Text>{tabKey()}</Text>
      </View>
      <View testID="dialogProbe" style={dialogMotion.style}>
        <Text>{dialogOpen() ? "open" : "closed"}</Text>
      </View>
      <Text testID="snapshot">{snapshot()}</Text>
    </View>
  );
}

mount(() => (
  <Window id="main" title="motion-harness" defaultSize={{ width: 800, height: 480 }}>
    <MotionHarnessApp />
  </Window>
));
