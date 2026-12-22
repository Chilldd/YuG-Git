import { interactionTransition } from "./motion";
import { Text, View, type ViewRef } from "nsh";
import { dim, monoFont, palette as c, row } from "../design/theme";
import { FocusableRow, Icon } from "./controls";
import { TREE_BASE_PAD, TREE_INDENT_STEP, scaledTreeRow } from "./fileTree";

export function TreeGuides(p: { depth: number }) {
  if (p.depth <= 0) return null;
  const levels = Array.from({ length: p.depth }, (_, i) => i);
  return (
    <>
      {levels.map((level) => (
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: TREE_BASE_PAD + level * TREE_INDENT_STEP + 5,
            width: 1,
            backgroundColor: c().line,
          }}
        />
      ))}
    </>
  );
}

export function formatVisibleCounter(activeIndex: number, visibleCount: number, totalCount: number): string {
  if (totalCount === 0) return "0/0";
  if (visibleCount === 0) return `0/0 · 共 ${totalCount}`;
  const base = activeIndex >= 0 ? `${activeIndex + 1}/${visibleCount}` : `–/${visibleCount}`;
  return visibleCount !== totalCount ? `${base} · 共 ${totalCount}` : base;
}

export function TreeDirRow(p: {
  dirKey: string;
  name: string;
  depth: number;
  collapsed: boolean;
  onToggle: () => void;
  rowRef?: (node: ViewRef) => void;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  return (
    <FocusableRow
      id={"treeDir-" + p.dirKey}
      rowRef={p.rowRef}
      role="treeitem"
      focusable
      expanded={!p.collapsed}
      accessibilityLabel={`${p.name}，目录，${p.collapsed ? "已折叠" : "已展开"}`}
      onPress={p.onToggle}
      onFocus={p.onFocus}
      onBlur={p.onBlur}
      style={{
        ...row,
        height: scaledTreeRow().height,
        marginHorizontal: 8,
        paddingLeft: TREE_BASE_PAD + p.depth * TREE_INDENT_STEP,
        paddingRight: 10,
        borderRadius: dim.radiusXs,
        borderCurve: "continuous",
        gap: 6,
        cursor: "pointer",
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={{ backgroundColor: c().hover }}
    >
      <TreeGuides depth={p.depth} />
      <Icon name="down" size={11} color={c().ink3} rotate={p.collapsed} />
      <Icon name="folder" size={13} color={c().ink3} />
      <Text style={{ ...monoFont(12, c().ink3), numberOfLines: 1, flex: 1 }}>{p.name}</Text>
    </FocusableRow>
  );
}
