import type { JSX, ViewStyle } from "nsh";
import { DiffView, type DiffSeparator, type DiffStats } from "nsh/base";
import { dim, fill, mono, palette as c } from "../design/theme";

export function CodeDiffView(p: {
  patch: string;
  language?: string;
  layout?: "split" | "unified";
  softWrap?: boolean;
  onStatsChange?: (stats: DiffStats) => void;
  renderSeparator?: (sep: DiffSeparator) => JSX.Element;
  style?: ViewStyle;
}) {
  return (
    <DiffView
      style={{ ...fill, ...p.style }}
      patch={p.patch}
      language={p.language}
      layout={p.layout ?? "unified"}
      softWrap={p.softWrap ?? false}
      indicators="classic"
      fontFamily={mono}
      fontSize={dim.code}
      lineHeight={dim.line}
      onStatsChange={p.onStatsChange ? (e) => p.onStatsChange!(e.stats) : undefined}
      renderSeparator={p.renderSeparator}
      styles={{
        side: { color: c().ink, backgroundColor: c().canvas },
        gutter: { backgroundColor: c().chrome, borderRightWidth: 1, borderColor: c().lineSoft },
        lineNumber: { color: c().ink3, fontSize: 11.5 },
        lineNumberAdded: { color: c().addInk },
        lineNumberDeleted: { color: c().delInk },
        content: { paddingHorizontal: 10 },
        lineAdded: { backgroundColor: c().addBg },
        lineDeleted: { backgroundColor: c().delBg },
        wordAdded: { backgroundColor: c().addHi, borderRadius: 3 },
        wordDeleted: { backgroundColor: c().delHi, borderRadius: 3 },
        indicatorAdded: { color: c().addInk },
        indicatorDeleted: { color: c().delInk },
        separator: { color: c().ink3, backgroundColor: c().surface },
        filler: { backgroundColor: c().chrome },
      }}
    />
  );
}
