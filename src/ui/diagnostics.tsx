import { Collapse } from "./motion";
import { linkedSignal, Scroll, Text, View, type ViewStyle } from "nsh";
import { border, dim, monoFont, palette as c } from "../design/theme";

export function createDiagnosticsToggle(resetKey: () => unknown) {
  return linkedSignal(() => {
    void resetKey();
    return false;
  });
}

export function DiagnosticsBox(p: { open: boolean; text?: string | null; style?: ViewStyle }) {
  return (
    <Collapse open={p.open && !!p.text} style={p.style}>
      <View
        style={{
          ...border(dim.radius),
          borderColor: c().line,
          backgroundColor: c().canvas,
          padding: 10,
          marginTop: 2,
        }}
      >
        <Scroll style={{ maxHeight: 120 }} smoothWheel>
          <Text style={{ ...monoFont(11.5, c().ink2), lineHeight: 18, userSelect: "text" }}>{p.text}</Text>
        </Scroll>
      </View>
    </Collapse>
  );
}
