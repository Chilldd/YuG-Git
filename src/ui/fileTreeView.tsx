import { interactionTransition } from "./motion";
import { computed, Text, View } from "nsh";
import { dim, palette as c, row, textToken } from "../design/theme";
import { FocusableRow, Icon } from "./controls";
import { TREE_BASE_PAD, TREE_INDENT_STEP, scaledTreeRow } from "./fileTree";

export function TreeGuides(p: { depth: number }) {
  const levels = computed(() =>
    p.depth > 0 ? Array.from({ length: p.depth }, (_, i) => i) : [],
  );
  return (
    <Each of={levels()} key="index">
      {(level) => (
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: TREE_BASE_PAD + level() * TREE_INDENT_STEP + 5,
            width: 1,
            backgroundColor: c().treeGuide,
            pointerEvents: "none",
          }}
        />
      )}
    </Each>
  );
}

export function formatVisibleCounter(visibleCount: number, totalCount: number): string {
  if (totalCount === 0) return "0";
  return visibleCount !== totalCount ? `${visibleCount} / 共 ${totalCount}` : String(totalCount);
}

export function TreeDirRow(p: {
  navigation?: import("./virtualWindow").RowNavigation;
  dirKey: string;
  name: string;
  depth: number;
  collapsed: boolean;
  onToggle: () => void;
  onKeyDown?: (e: import("nsh").KeyEvent) => void;
}) {
  return (
    <FocusableRow
      navigation={p.navigation}
      id={"treeDir-" + p.dirKey}
      role="treeitem"
      focusable
      expanded={!p.collapsed}
      accessibilityLabel={`${p.name}，目录，${p.collapsed ? "已折叠" : "已展开"}`}
      onPress={p.onToggle}
      onKeyDown={p.onKeyDown}
      style={{
        ...row,
        height: scaledTreeRow().height,
        marginHorizontal: 8,
        paddingLeft: TREE_BASE_PAD + p.depth * TREE_INDENT_STEP,
        paddingRight: 10,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        gap: 5,
        ...interactionTransition("hover", "background-color"),
      }}
      hoverStyle={{ backgroundColor: c().hover }}
    >
      <TreeGuides depth={p.depth} />
      <Icon name="down" size={10} color={c().ink3} rotate={p.collapsed} />
      <Icon name="folder" size={12} color={c().ink3} />
      <Text style={{ ...textToken("dirName", c().ink3), opacity: 0.92, numberOfLines: 1, flex: 1 }}>{p.name}</Text>
    </FocusableRow>
  );
}
