# Keep skeletons in sync with the UI

Use this alongside the platform guide to maintain existing skeletons. Follow separate workflows for first generation, first integration, undo and reopening.

## Share layout changes automatically

From the first preview, prefer a single side-effect-free layout for Original and skeleton. Keep rows, columns, order, spacing, constraints, typography and breakpoints in that layer. Supply real content or placeholders at the leaves. If field descriptors or column definitions exist before the request, iterate the same structure in both states. Have the host type checker or tests flag new columns without placeholder policies. Preserve known content and usable actions. Avoid early requests, duplicate business trees, dependencies on live data or production imports from preview code.

- Reuse shared layout directly. Change a shared dimension once without duplicating constants.
- Keep normal paths intact during preview. If sharing requires restructuring production components, reuse current styles, constraints or pure subviews and identify remaining independent pieces. Extract common layout only within approved integration or maintenance scope. Protect view identity, focus and request lifecycles.
- For standalone templates and exports, locate sources, generators and consumers. Edit the source rules and regenerate in dependency order. Avoid hand-editing outputs. Minimize duplicated constraints. Use existing checks or compare stable slots and layout in appropriate host tests without adding runtime dependencies.

## Triggers and scope

| Request | Action |
| --- | --- |
| UI edit with this skill active | Identify related skeletons and manual rules before editing. Check affected variants afterward and sync within scope in the same task. Report out-of-scope issues when restricted to UI or named files. |
| Sync or refresh skeletons | Maintain existing targets in scope directly. Keep previews preview-only and update only the loading presentation of integrated targets. Preserve real loading boundaries and triggers. Skip first-time integration questions. |
| Review or check for drift | Report matches, required changes, intentional differences and unverified areas. Keep the review read-only. Avoid baseline writes, output regeneration and automatic fixes. |
| Reopen or refresh a preview page | Reuse the existing entry without regenerating. If explicitly asked to sync first, do so before opening. |

Prefer the specified component, selection, change set or comparison baseline. Otherwise inspect current edits, staged and unstaged changes, additions and renames. Trace consumers of shared styles, design tokens, subviews, resources and variants. Compare current implementations directly even without Git or earlier records. A clean working tree cannot establish alignment. For project-wide checks, cover every identifiable existing skeleton and list coverage gaps. Pair targets by real references, rendering branches and call sites. Report missing counterparts without turning sync into bulk first-time integration.

## Compare, update and verify

1. Compare current UI, existing skeleton and manual refinements. Use prior versions to separate changes on each side when possible. Match stable field identities, layout roles and constraints. Compare additions, removals, order, groups, alignment, line counts, visible outlines, breakpoints and optional conditions known before loading. Equal counts or heights alone are insufficient. Ignore copy changes, different samples, newly observed unknown optional data and reasonable Estimated width differences.
2. Change only verified differences. Add shapes for new guaranteed fields. Recheck early evidence for optional fields. Remove exclusive gaps with deleted fields. Move customizations by stable identity during reordering. Revisit reasons for merges, omissions and independent actions. Preserve applicable manual groups, line budgets, colors, motion, accessibility and platform differences. If both sides changed ambiguously, a component disappeared or scope is unclear, finish safe changes and report conflicts. Avoid wholesale replacement or unilateral file deletion.
3. Verify affected Original, Still, restored states and neighboring variants using the platform guide. Compare samples to ensure structures follow layout and stay independent of unknown data. For integrated targets also test real loading, ready, empty, failure and retry. Fix related issues only. Repeat the comparison read-only and stop writing when unchanged. Report automatic updates, actual repairs, preserved choices, conflicts and gaps. If an SDK is missing, separate static results from unrun tests.

## Sync in future agent tasks

Only when explicitly requested, find project instructions the active agent actually reads, such as `AGENTS.md` or `CLAUDE.md`. Add one scoped rule using existing conventions, avoid duplicates and explain how to disable it. Leave global configuration alone. Adapt the invocation and component path to the host.

> After changing UI, layout resources or shared styles in this directory, use `$skelecho` before delivery to sync affected existing skeletons. Preserve manual rules and integration status. Skip read-only tasks, explicitly excluded files and first-time integration. If the skill is unavailable, report what remains unchecked.

This covers agents that follow those instructions. Manual editor saves rely on shared layout or the automation below.

## Optional file checks and sync on save

By default, rely on shared layout and the current task. Install no hooks or background processes. For requested external watching, CI checks or an existing generation pipeline, use [sync.cjs](../scripts/sync.cjs) if appropriate. Without Node, use host build dependencies, tests or existing watchers. Avoid runtime dependencies in native apps. Configure ongoing project rules, files or background tasks only on request.

Run from the target project root. Set `TOOL` to the installed script's actual path. Use separate state for each independently generated target. Verify the UI and skeleton before recording. Supply project-relative paths, including related layout, children, styles, rules and generators. Only list standalone outputs that can safely be rebuilt under `--generated`. Put handwritten or colocated skeletons under `--ui` and use read-only checks or notifications.

```sh
node "$TOOL" record card.sync.json --ui Card.tsx Card.css render-card.cjs --generated Card.skeleton.svg
node "$TOOL" check card.sync.json
node "$TOOL" watch card.sync.json
node "$TOOL" sync card.sync.json -- node render-card.cjs
node "$TOOL" watch card.sync.json -- node render-card.cjs
```

- The filenames are examples. State stores only relative paths and digests. For CI, `check` exits 0 for unchanged tracked files, 1 for changes needing review and 2 for missing files, configuration or execution errors. File changes are clues. Always verify the visual result. After renames or dependency additions, confirm scope and revalidate before recording. Never overwrite a baseline just to clear a failure.
- `watch` only notifies by default. Stop with Ctrl+C. With a command, `sync` checks once and `watch` keeps polling. Only supply an existing or authorized, reviewed host command that **generates just that target and verifies it**. There is no universal generator. Never connect untrusted commands or unrestricted agent writes to the watcher. Commands run locally and failures cannot roll back their writes.
- Generate only on input changes. Stop if generated outputs were edited before execution. Preserve the baseline on failure or if inputs change during the run. Review manually before continuing. Avoid concurrent writers. Test one edit, an unchanged repeat and protection of manual changes on a temporary fixture. Report the actual mode, covered files and stop instructions. Only claim active monitoring when running.
