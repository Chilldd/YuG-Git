# SkelEcho · Web

Determine whether the user wants generation, review or refinement. Inspect the project's components, styles, requests and loading branches. Reuse its framework, files and placeholders. Otherwise implement responsive placeholders alongside the component and styles. Estimate unknown text from layout slots and verify against rendered layout during development. Never mount an extra loaded UI on the production first screen for measurement or call a model at runtime. Provide accessible loading feedback, hide decorative shapes and avoid duplicate focus targets.

Installing the skill makes this workflow available without modifying the site. Use demo-specific generators, examples, ports, rule formats and commands only after identifying the SkelEcho demo repository by `src/skelecho-plan.json` and `prepare.cjs`. Elsewhere express decisions in host code and use host launch and test commands. After generation or refinement, inspect, repair, recheck and open the target's local `?skelecho` preview automatically. Provide a clickable link and exit instructions.

## Sync existing skeletons

Follow the [sync workflow](sync.md). Share pure DOM layout, CSS Grid or Flex, container queries and tokens. Swap content and placeholders in place at stable slots. Check breakpoints, rows, columns and clipping. Keep real-data measurements from overwriting Estimated. In the demo repository check `reviewIf`, base fixtures, templates and static SVGs together. Regenerate only when needed in the order below. Use first-preview and integration steps for corresponding new tasks.

## Preview and approval

### Preview by default

1. Record scope, existing edits, the normal page and loading behavior. Start preview without asking for file placement. Keep review and explanation read-only.
2. Build a reversible development preview in existing files using host entries and styles. Use one floating toolbar across the project. Preserve production pending branches, Suspense fallbacks, route loading, requests, cache and business behavior. Normal URLs and production builds keep their original behavior, even with preview parameters in production.
3. After each generation or refinement, run the mandatory checks below, fix issues and repeat. Open the in-place preview. Give its link, verified results, color sources and exit steps. Explain any launch failure. Viewing the preview, switching animation, removing parameters, praise and silence do not authorize integration.
4. Ask once in chat, “Would you like to apply this preview, refine it, keep the preview only, or undo these changes?” Honor an existing choice. Otherwise deliver the preview and wait for a decision.
   - **Refine** in the same preview entry and component, recheck and show the result.
   - **Keep preview only** leaves the development entry in place. Explain reopening and stop.
   - **Undo** removes only changes from this task. Preserve unrelated work, flag conflicts before unsafe removal and verify restoration.

### Apply after explicit approval of the current preview

1. Stay within approved scope. Review project conventions and recommend a concrete path. Respect existing placement or no-new-file instructions. Otherwise ask for the project convention (recommended), a sibling file, the original file or a central skeletons directory. Wait for the answer.
2. Connect approved visuals and motion to the real loading boundary. Preserve ready content, interactions, empty states and errors. Retain the shared development preview unless removal is requested. Apply excludes commits, pushes and deployment.
3. Verify real loading, success, empty results, failure and retry without parameters. Check development preview and production isolation. Repeat mandatory checks and repairs. Report paths, actual results and coverage gaps. Without a reliable signal, keep the preview and explain the missing dependency. Never fake production loading with timers.

## Identify three boundaries before generating in every project

Read the component tree, callers, conditional states, hit testing and final styles. Identify each boundary in Original and record why it applies. A node can serve multiple roles. Avoid scanner heuristics based on names, classes, fixed dimensions, area, tree depth or smallest children.

- **Layout bounds** determine alignment, padding, margins, gaps, rows, columns and reserved space. Preserve constraints and neighboring positions.
- **Interaction bounds** include real hit areas, transparent padding, delegated events and pseudo-element extensions. Preserve targets, events, focus, semantics and loading-specific disabled behavior. Keep the visual layer transparent to interaction.
- **Visual bounds** trace the visible body. Paint here by default. Leave transparent wrappers, hit padding, alignment gaps, shadow extensions and decorative space clear. Preserve offsets, centers, diameters, aspect ratios, individual radii and clipping. A 50% radius on a rectangle can be elliptical. Avoid inferring a diameter from the shorter wrapper side or forcing the subject to center.

**Reuse layout and replace only necessary visuals.** Establish layout, hit areas, subjects and independent neighbors from Original before adding skeletons. Identify paint and clipping owners and protected gaps. If mounted, retain layout, events, state and focus and swap paint within the slot. If unmounted, reuse pure components, styles, tracks, alignment, ratios and responsive constraints. Avoid early data mounts, requests, duplicate interactive trees and hard-coded snapshot coordinates. Where reuse creates side effects, reproduce only necessary constraints in the skeleton.

Estimated predicts unknown content. Measured compares rendered content. In both, estimate or merge only within chosen visual units and preserve inter-unit gaps. When a scanner sees only wrappers, find the drawing node or reproduce its constraints without stretching the component.

Inspect backgrounds, borders, pseudo-elements, masks and independent semantics at each layer. A transparent button may need only its glyph. A filled button can become one shape. Cards can retain real surfaces and inner media, with independent outlines preserved separately. Once a whole unit is represented, stop filling children. For avatars, icons, thumbnails and nested media, check the DOM box against the content box, object-fit, object-position, SVG viewBox and paths, ancestor overflow, clip-path, transforms and effective radii. If internal image transparency cannot be established from styles, explain the limitation or ask. Never inspect image contents to guess.

## Establish the Estimated structure in every project

List what is provable before loading, ahead of simplification or width estimates. These rules take precedence over examples, measurements and past decisions. Use render conditions, dependencies, constraints and readiness signals. Never infer structure from component names, business keywords, CSS class meanings, content matching or mock frequency. Callers need no manual annotations.

- Dynamic and user-generated data can have unknown structure, count, order and copy. Fixtures, mocks, screenshots, current DOM, previous responses and displayed records can verify layout only. Separate what types allow, what a sample contains and what is guaranteed before loading. Default to stable per-record structure.
- Record evidence for every optional slot. Except for the image policy below, reserve only contract guarantees, always-reserved slots including fixed fallbacks, or reliable current-request presence signals. Remove unknown unbudgeted attachments, nested replies, badges, identities, direction and expansion along with exclusive parents, dividers, indentation and gaps. Use visible contours for known media without reading content. Use a stable group when presence is known but count is unknown.
- Share one base template per component, variant and known precondition. Budget repeat counts by available space or an independent loading requirement. Avoid iterating sample data, cloning records or guessing variants by index. Build structural input without unknown branches, then measure in the host layout. Derive line counts from typography or budget. Adapt only to viewport, known variants or reliable new metadata. Preview, export and first paint share the contract. Use Measured only to check actual content.
- **Identify the repeated unit first.** Read the rendering loop and caller to distinguish a record from a guaranteed multi-slot group. Verify start and end edges, independent columns, anchors and attached media. Preserve guaranteed opposing alignment, avatar slots and row relationships even when text and group counts are unknown. The repeat budget chooses how many groups. It cannot invent variants within them. Keep free lists independent.
- **Keep unknown direction neutral.** After removing direction-specific shapes and indents, check whether the result still implies all items belong to one side. Use neutral rows or groups in the common content area as needed. If both fixed groups and free lists are plausible, ask whether layout is predetermined. Pending confirmation, keep shared structure and state the assumption.
- For example, a guaranteed two-line identity and body share a base template across text-only and deeply nested multi-image samples. Add a fixed cover only for a variant whose route guarantees it.

**Exclude preview bias.** Read normal rendering independently before examining sampling. Elements hidden only during sampling or loading can still be required. Distinguish unknown values from unknown rows. Simplify fixed rows while preserving recognizable anchors. Test those anchors independently of previous omission lists.

**Check related branches.** When correcting an omission, search every use of the same sampling flags or early exits. List missing regions, conditions and evidence. Restore regions with no business condition or other shape carrying their layout role. Budget wrapping body lines explicitly so short sample words cannot collapse a paragraph into one line.

Use normal UI with varied data as an independent reference for omissions and extra shapes. When an optional middle region disappears, compare fixed sections from both top and bottom for alignment, spacing and line count. Attribute height differences to optional regions, line budgets or unexplained deltas. Investigate every remainder. A simplified sample compared only to its own template cannot establish alignment with Original.

**Treat continuous prose as one reading area.** Check normal rendering and data sources. Paragraph breaks, quotation, emphasis, font weights and separate tags can all be typography within one region. Give Estimated a shared paragraph and line budget with designed paragraph spacing and rhythm. Let Measured follow actual paragraphs and wrapping. Only independent business conditions justify optional modules. Split or join the same text and change emphasis to verify a stable template and enough final-paragraph space.

**Separate media slots from file loading.** Preserve explicit user layouts and caller-guaranteed slots even without URLs, intrinsic sizes or download results. Use container grids, aspect ratios, gaps and radii. Verify each slot, count, boundary and following region. Keep user-specified layouts scoped to their intended targets.

### Budget optional images in Estimated

User instructions override prevalence estimates. Separate fixed slots, known media and unknown optional media. Estimate only the last group once during development and reuse the decision per variant. Avoid runtime model calls, analytics or new tracking. Preserve normal optional behavior.

1. Read callers, branches, fields, layout and no-image fallback. Match visible bodies inside guaranteed slots and persistent frames, preserving clear margins. Remove known-absent optional regions and gaps. Follow known-present layouts, reserving one block for unknown counts. Show ready data while awaiting images separately and handle failures. These signals override prevalence.
2. For unknown presence use user guidance or existing authorized aggregates for the same entry and variant. Divide records with at least one relevant image by records with known image status. Exclude fixed avatars, icons, duplicates and unknowns. Inspect structural aggregates only. Avoid images, URLs and personal content. Record time window, denominator and scope. Never report percentages from small, biased or mock-only samples.
3. Treat thresholds as guidance. With reliable rates of at least 80%, reserve one neutral region per record. At most 20%, omit it and reclaim space. Otherwise weigh primary task completion without images, hierarchy, blank space and layout shift. Favor one region for image-led content and omission for text or actions. Never sample by proportion, randomize rows, infer count or order, or mimic sample collages. Use the container's design ratio.
4. When evidence conflicts or remains insufficient, group uncertainties into one question. “Is this area usually image-led or text-led? Should we reserve one image area while loading or omit it?” Recommend an option and explain tradeoffs without asking for fixtures. Pending an answer, label the assumption in a reversible preview. Default to omission without evidence. Distinguish real aggregates, user choices and layout inferences at delivery.
5. Test zero, one and multiple images plus known presence and absence before loading. Under identical unknowns, Estimated stays constant while Measured follows the record. Check each fixed slot, the outer boundary of generic regions and reclaimed space for omissions. Never assume every loaded image is guaranteed or skip an entire case.

## Base colors and action groups in every project

1. Check host tokens, themes and skeleton components first. Choose a semantic or neutral color for the actual surface. If missing, define a local opaque neutral in host styles by mixing foreground into background. Start with 11% in light mode and 15% in dark mode and adjust by measurement. Avoid mandatory ratios and external design systems.
2. Use one base tint and effective opacity across a shared background. Convey hierarchy through size, spacing and shape. Adjust only for distinct surfaces with insufficient contrast and record why. Prefer opaque fills. Inspect stacked alpha, control defaults, hover, shadows, ancestor opacity, pseudo-elements, filters, gradients and overrides for unexpected tint changes.
3. Decide operability separately from visibility. Inventory each group's normal, active, disabled and conditional branches. Give peers one treatment, either omit or represent all. A usable control can hide its icon. Where preview needs access, preserve real hit areas, keyboard focus, events, accessible names and state. Replace visuals only. Keep overlays click-through. Never expose a single business icon for testing, duplicate focusable controls or enable unknown operations. Separate preview tools from product actions.

## Preserve recognizable structure

**Could someone still predict the layout without this element?** Identify its role, imagine its removal and omit only when adequate structure remains and another shape adds clutter. Avoid optimizing for fewer blocks alone.

1. Read JSX, callers, bindings, interactive states and CSS. Check the component's task on each page. In the demo repository only, start with `src/examples.tsx`, `src/nested.tsx` and `src/styles.css`, then verify `src/skelecho-plan.json`. Treat past decisions as hypotheses.
2. Inspect the skeleton alone for regions, row counts, reading order, independent actions, image slots and comparable columns. Identify what surviving cue preserves each role. Keep or redraw elements when removal misleads, leaves holes or implies a nonexistent control. Small size, faint color or repetition alone cannot justify deletion.
3. Try keeping, merging and omitting. Establish rows, columns and action boundaries first. Examine decision-critical fee columns, independent actions and key state-dependent positions separately. Equal amounts in one sample may serve distinct purposes.
4. Challenge assumptions at narrow widths, with wrapping, empty values, long text and state changes. Retain guaranteed elements of uncertain hierarchy. Follow the image budget for unknown media and omit other unknown optional elements initially. Never force a merge quota. Honor explicit user preferences.

Review UI only. Inspect image outlines from layout and styles without reading pixels, files or addresses. Keep body copy, personal information, data values and secrets out of decision files. Make semantic decisions yourself without manual annotations, another model or scanner rules that infer roles from names, length, color or font size.

## Separate information hierarchy from layout

Information hierarchy guides visual weight. Layout determines which anchors must remain. Identify lines, aligned columns and action regions before deciding. Compare line starts, vertical positions, avatar alignment and independently changing fields before and after merging. Replacing two lines with one centered line changes structure even at equal height.

- Preserve primary and secondary lines for the same object. In a byline, give the name its own bar. Merge date, separator and reading time within the second line. A shorter dynamic bar can work there. In Measured use the actual extent of each line.
- Check actions and alignment within a line. Prefer merging a tightly attached leading radio, checkbox or completion button with its label during loading. Preserve wrapping. Consider whether independent representation is needed during loading even when a control is clickable later. Keep a control separate when in its own column, detached or available while loading. Keep item and total amounts in their respective columns even when values coincide.
- Check other contexts, wrapping, option changes and replacement data. Reverse merges that swallow independent fields or collapse lines. Avoid reconstructing every ornament.

## Recheck spacing and tint after omitting icons

Decide merges from the component and layout. Avoid automated deletion by size, name or color. Verify starts, ends and usable widths for each omission.

- When merging a dot, icon or radio with a label, start the bar at the prefix's visible leading edge. Draw continuously only inside that visual unit. Preserve layout, hit areas, padding, borders and independent columns. Compare neighboring rows, wrapping, RTL and narrow widths. Combine a board status dot with its heading. Keep circular notification badges, avatars and independent switches.
- After dropping a trailing menu, heart, count or timestamp, check for a residual flex or grid slot shortening text. Reclaim estimated room only when all later siblings are intentionally omitted and there is no independent column, reserved target or designed gap. Preserve actual layout and estimate within the new budget without stretching to full width. For a direct child use `rowSlot: true`. For one pure wrapper use `rowSlot: "parent"`. Keep real widths in Measured. Overlaid media badges occupy no flow space.
- Compare text, controls and media on page, card and nested surfaces in both themes, at rest and at the faintest animation frame. Use the actual painted background beneath each shape. Avoid disappearing shapes or bright spots. Match final colors on identical surfaces. Keep opaque outlines around overlapping avatars. Check static exports and avoid tinting the whole parent again.
- Record reclaimed gaps, intentionally preserved columns and reasons per case. Check prebuilt and live previews for peer alignment, line counts, sizes, overlap, overflow and background differences.

## Evaluate page purpose and sample reliability

Trace user intent, page entry, calls and sources. Treat screenshots, mockups, showcase demos and fake records as samples by default. Even literal JSX in a demo can represent unknown-length content. Estimate consistently by component and role. Display final text directly when available at loading time, as on a static page serving final HTML. Check each field.

If uncertainty about sample versus final copy would change a group's visibility, ask once per page or group. “Are these headings final at first paint, or will data or translations supply them later?” Proceed with known portions. Avoid requesting per-field labels. When delegated, state assumptions, favor placeholders for unknown copy and preserve explicit modes.

## Respect text preferences

Users can choose ready text, bars, temporary omission or agent judgment per page, component or field group. Apply the most specific choice consistently to the same role within scope and respect exceptions.

- If users want to choose, propose treatments with rationale and layout impact grouped by component and role. Wait on disputed fields. For example, “The heading is translated and ready. Should the pending timestamp have a bar or stay hidden?”
- When delegated, check readiness at loading time. Unknown length alone cannot establish readiness. Valid displayable cache for the active account and locale counts as ready. Keep bars for pending core content or alignment columns. Hide auxiliary times, counts or status only where structure remains clear. Preserve necessary space.
- For requested but unavailable content, explain the missing dependency and offer a placeholder or temporary omission. Never use sample or guessed values. Honor explicit all-gray comparisons. Use the following defaults where preferences are unspecified.

## Decide readiness before width

For each field at the actual loading frame, record dependencies, displayability and the replacement signal. Analyze dependencies during development and use host readiness signals at runtime. A component can mix real text and placeholders.

1. Trace JSX, props, translation calls, requests, caches and loading boundaries. Separate product constants from mocks. If an ancestor waits for the language bundle, account for that guarantee.
2. With Starling or any i18n system, check active locale, resources and specific entries. Inspect initialization, preloading, cache, locale switching and fallback behavior without assuming SDK APIs. A key, stale locale cache or echoed key cannot prove readiness. Approved fallback copy can count. For absent dependencies document conditions without installing or mocking them.
3. Check message selection, interpolation and plural rules. A translated sentence may still depend on permissions, count or user state. Show independently readable fixed labels. Wait for complete indivisible sentences. Never present an unknown switch as off or an unknown count as zero. Treat valid false, zero and empty results as completed.
4. Reuse ready UI and typography without overlay or animation. Skeletonize pending parts only. Show independently meaningful values that arrive early and protect controls missing their labels. Recheck on account or locale changes. Follow project fallback, error or empty states after failure.
5. Estimate only placeholder branches. Group by component, inline role and available slot. Match ratios, caps and alignment across identical roles, slots and font sizes. Avoid sample English or translation-key widths. Default primary lines to 60% and descriptions to 40%, preserving separate baselines. Allow natural lengths and wrapping once translations arrive.

### Review baseline for 14 examples

Verify actual data sources before integration.

- **Slider** retains the image, label, value column and visible rail for unknown values. Avoid sample thumb positions, filled proportions and full hit-area fills. Keep ready adjustable controls interactive.
- **Settings** assumes three guaranteed rows. Show ready section names, titles and descriptions. Represent pending switches separately. When translations are pending, match widths within each title and description group. Wait for remote configuration if it determines rows.
- **Dashboard and Project board** can show known metric names, fixed time ranges and predefined stages. Wait independently for values, charts, city ranks, tasks and assignees. Check dynamic filters and custom stages separately.
- **Order summary and Team access** retain translated fixed headings and total labels. Confirm delivery options before showing them. Prices, fees, roles and sharing scope depend on data.
- **Product card, Product grid and Profile** require separate catalog, pricing, identity, follow and bag checks. Avoid implying unfollowed or unadded states while action copy depends on pending data.
- **Blog post, Article, Social feed, Chat thread and Notification list** require record-level checks for text, bylines, times, messages, events and unread state. A translated notification may still need a name. Follow the current media stage and budget.

## Rules specific to the SkelEcho demo repository

The gallery compares all-gray geometry. Product loading preserves ready content. Estimated defaults to the base structure and unknown text for all 14 examples. Sample stable slots only. Measured compares actual rendered widths. Starling, backends and user input identify sources without determining widths. Record `source` for `width` and `inline`. Estimate `i18n` for pending translations, `ugc` for user content and `data` for API or state-dependent copy. Reserve `static` for `width` rules requiring known measured width. Omit `ratio` and `maxEm` for static rules.

Share a rule across same-level peers within a component. Use `shared` for single lines that must use the narrowest slot beside controls of different sizes. For shrink-wrapped labels whose trailing siblings are all omitted, use `rowSlot` for remaining row width. Check full wrapped lines and the final-line ratio.

Implement retained real content and partial loading in component render branches. `skip` only omits shapes. For skill-only work update decision guidance without modifying runtime, decision files or generated assets.

Use existing DOM selectors in `src/skelecho-plan.json` relative to each example's `.actual`. Scope to the component. Avoid dynamic classes, text, ordering and skeleton-specific JSX markers. Separate records with different rationales.

- `reason` records the design tradeoff in the project's UI language. State the surviving cue or why items merge or stay separate. For example, “The name and date keep separate baselines beside the portrait.” Avoid generic rationales such as “secondary”, “too short” or “visual optimization”.
- For `skip`, `inline`, `prefix`, `align` and `block`, write a concrete `reviewIf` such as “Revisit if the time range becomes a filter.” This prompts future review and has no runtime effect. Separate observations from chosen ratios.
- For dynamic `width`, `ratio` expresses the single-line fraction of available space. `maxEm` caps length. Default single-line UGC to 0.6. Fill dynamic multiline text except for a 0.4 final line. Bar height is 0.72 of line height.
- `inline` merges auxiliary fields on one line. `count` is expected child count. Size the group using row ratio and optional maxEm. Preserve separate shapes on wrapping or independent actions.
- `prefix` merges a leading icon or radio with a label. For a small standalone button tight against a title, combine `skip` on the button with `align` on the row. Start at the logical visible edge and exclude transparent hit padding. Preserve backed badges, avatars and images at actual geometry.
- `skip` suppresses redundant shapes. `block` represents one dense graphic as a single area. Both stop subtree traversal. First check for lost media, important fields and independent controls.

## Automated visual bounds checks after every generation, edit and repair

Run these checks during Still below. For changes to the skill itself, run isolated regressions only. Avoid writing to or starting previews in consumer projects.

1. Use unmodified Original as an independent baseline. At each real breakpoint, test the boundary and both sides, compact and expanded states and both themes. Compare Original → SkelEcho → Original under identical conditions. Mark unavailable states as inapplicable. Wait for fonts, layout and transitions to settle. Use a common stable ancestor as origin so a moving wrapper cannot cancel a position error.
2. Compare all three bounds, centers, ratios, effective radii, four margins, neighbors, gaps and expected paint inventory automatically. Check expansion, clipping, shifts, distorted circles, filled transparent regions and repeated parent-child fills. Verify interaction with edge hits and keys. Inspect parents, pseudo-elements and overlays even when boxes, colors or screenshots agree. Document intentional differences from merges, estimates and omissions beforehand. Exempt only those differences and check surrounding anchors.
3. Load [visual-bounds.cjs](../scripts/visual-bounds.cjs) from the skill in the test process. For each state reacquire handles and run `page.evaluate(capture, handles)` in Playwright. Supply a stable ancestor `origin`, layout node `layout`, subject `visual`, `interaction` or null, `neighbors` and stable ordered `paints` for the unit, including the subject and unexpected painting parents. Check each state's paint inventory independently. Two matching selected DOM boxes alone are insufficient.
4. Scroll controls into view. The script checks actual center and four edge hits, tabIndex, disabled and inert. Add normalized hit-area coordinates in `hitPoints` for extensions, occlusion and outside points. Separately exercise events, focus, keyboard and accessibility using safe actions.
5. Limit deeper inspection to anomalies, transparent wrappers, clipping, pseudo-elements, complex styles and ambiguous subjects. CSS risk signals request evidence and cannot select layers. For uncovered risks pass `requireOutline: true`. Inspect local Original, ancestors and gaps for lost clips, coverage, duplicate fills and overflow. Avoid rereading the whole project. Judge moved corner radii by the resulting outline.
6. Compare outlines only on isolated solid-color fixtures. Use a fixed crop relative to the same stable ancestor including surrounding space, identical DPR, zoom and theme. Substitute known solid colors while preserving constraints, pseudo-elements and clipping. Avoid per-content crops, real images, internal alpha inspection and full-page pixel comparisons. Pass decoded RGBA and known background and foreground RGB triples to `outline({width,height,data},background,ink)`. Save the result as the matching snapshot's `outline`. Equivalent outlines can explain radius differences only. Position, duplicate layers, spacing and interaction still require checks. For unreliable assets, gradients, rotations or antialiasing, verify paths, clipping, hits and space with host tools or report gaps.
7. Compare states with `assess({original,skeleton,restored,repairs})`. A `pass` covers automated assertions only. Verify interactions separately. For `review` gather missing evidence before changing code. For `repair` rule out legitimate estimates, antialiasing and measurement noise, then fix confirmed defects. At `stop` the two repair rounds are exhausted. Use equivalent host assertions if capture fails or is unavailable, or mark checks unverified. The script reports findings. The agent performs authorized repairs. Without Node, retain these criteria without adding runtime dependencies.

## In-place development preview

Implement these capabilities during Preview and reuse the entry during Apply. Inspect routing, development guards and loading boundaries. Work in existing files without adding dependencies, files, pages or routes. Leave app code untouched for skill-only work or explanations.

1. In development, append `?skelecho` to the original URL to pin skeletons. With an existing query, append `&skelecho` before the fragment. Check parameter presence since an empty value is valid. Preserve the bare flag, other parameters and fragment on updates.
   - Original keeps the toolbar and uses `?skelecho&view=original`. Refreshing or sharing the development URL must retain Original. Switching back removes the preview's `view=original` and restores the chosen motion. For migrations support `?silhouette` and `?silhouette=1` for skeletons and `?silhouette=0` for Original. Honor legacy `view=original` and normalize to `?skelecho`.
   - `view=original` alone never enables preview. Remove only preview-owned parameters to exit. If the host uses `view`, follow host namespacing to avoid collisions.
2. Switch at the original render location within the selected loading boundary. Keep layout, scroll, component state and other regions intact. Override presentation only. Preserve requests, cache and data. Allow skeletons to persist after data arrives. Original restores normal rendering, including the app's loading logic for pending data.
3. Show a bottom viewport toolbar only in preview, using `position: fixed` outside layout flow. Provide Original / SkelEcho and an animation dropdown. Default generated skeletons and previews to Shimmer, a single gentle horizontal sweep shared within each component and clipped to placeholder shapes. Honor explicit choices. Offer Shimmer, Pulse, Wave and Still. Respect reduced motion. Apply immediately without reloading and persist selection across refresh and hot updates. Removing preview parameters exits. Production ignores preview parameters and never mounts the toolbar.
4. Accept browser selections and natural-language requests for merging, omissions and animation changes. Verify scope, edit and recheck in place. Avoid building an extra editor or selection tool.
5. Test the bare flag, switching, animation, refresh persistence, removal and normal URL on the development server. Verify production guards. Report parameter conflicts or integration limitations honestly.
6. Unless asked otherwise, reuse the local development server after checks or start it with host commands. Build the link from the actual address and route, preserving query and fragment. For example, `/orders?tab=open#total` becomes `/orders?tab=open&skelecho#total`. Normalize an existing preview parameter without duplication. Avoid hard-coded demo addresses, ports and sample routes.
7. Open the link in a visible tab using available browser tools, verify the target shows SkelEcho and leave the preview open. If browser control is unavailable, provide a working local link and disclose that it was not opened. Report server or routing failures without inventing links or results.

### Floating toolbar and animation menu

Scope these styles to the development toolbar. Reuse host fonts, theme, icons and compatible menus. Avoid new dependencies or changes to business components.

- **Fix the outer toolbar to the bottom center of the browser viewport.** Apply the following CSS or its framework equivalent directly to the outermost toolbar. Use the project's overlay level above normal content.

  ```css
  .skelecho-preview {
    position: fixed;
    left: 50%;
    bottom: calc(20px + env(safe-area-inset-bottom, 0px));
    transform: translateX(-50%);
    width: max-content;
    max-width: calc(100vw - 24px);
    box-sizing: border-box;
    margin: 0;
    z-index: 1000;
  }
  ```

- Mount at the top level, clear of scrolling or transformed ancestors. If transform, filter, perspective or contain changes the containing block or clips the bar, use a Portal or Teleport to `document.body`. Keep fixed positioning. Avoid absolute or sticky substitutes, footers, spacers, extra grid rows, bottom padding, margins and page height changes. Open the menu upward outside normal flow. Keep the bar stationary during mode changes.
- On desktop and narrow screens verify computed fixed positioning and identical viewport coordinates at mid-page and bottom. With content state held constant, hide and show just the bar. Verify body coordinates and page and nested scrollHeight remain unchanged.
- Use a light gray pill, 1px subtle border, 4px padding and soft shadow. Group Original and SkelEcho in 34px-high controls with 13px type at weight 500. Give the selected option a white pill and slight shadow. Keep inactive options transparent. Use dark equivalents and high-contrast text in dark themes.
- Separate the right trigger with a thin 16px vertical divider. Show the current animation and a small chevron pointing up when open. Reserve width for the longest option. Use a custom menu aligned with the pill's right edge, 8px above it, about 144px wide with 5px padding, 16px corners, 1px subtle border, opaque background and soft shadow. Tighten narrow-screen spacing, constrain height and scroll internally to avoid clipping or page expansion.
- Give Shimmer, Pulse, Wave and Still separate 34px rows with 10px corners and horizontal padding. Align labels left and the selected checkmark right. Use soft gray hover and a clear inset theme-colored keyboard outline. Avoid native blue selection and post-click blue rings.
- Use `aria-haspopup` and `aria-expanded` on the trigger, `menu`, `menuitemradio` and `aria-checked` for the popup. Focus the current item on open. Cycle with arrow keys, jump with Home/End and choose with Enter or Space. Selection applies immediately and closes. Escape cancels. Return focus to the trigger in both cases. Close on outside click or Tab away without stealing focus. Check both themes, narrow screens, keyboard and selection after refresh.

## Mandatory inspection, repair and recheck

Run this process after every generation, integration or loading-state edit without waiting for a request. Preserve read-only reviews and respect user scope and browser restrictions.

1. **Establish a baseline.** List affected components, shared styles and representative pages. Record readiness signals, expected visible content and required structure. Start with existing host tests. Use local development, available test data and browser tools. Avoid added preview files, telemetry, production measurement and real business writes.
2. **Inspect each case visually.** Wait for fonts, layout and required resources. Capture Original, pinned SkelEcho and restored UI at the same route, data and scroll position. Inspect every comparison. Builds, screenshot existence and block counts cannot substitute for observation. Keep screenshots temporary and uncommitted, redact sensitive material and assess media only by visible boundaries. Review hierarchy, grouping, two-line baselines, prefix gaps, parent-child overlap, low-priority fragments, spacing and button state. Keep justified differences.
3. **Measure geometry and responsiveness.** Compare bounding boxes, computed styles and scroll dimensions relative to each container. Check media, line starts, columns, key actions, clipping, overflow and shifts across modes. Cover desktop, phone, both sides of real CSS breakpoints and minimum and maximum content widths, especially the widest single column before switching to two columns. Separate subpixel noise and expected copy differences from misalignment. Avoid fitting estimates to individual samples.
4. **Exercise interactions.** Recheck available themes, short and long content, initial load, refresh and reduced motion. Use the mode switch, animation menu, keyboard, reload and parameter removal. Verify the fixed bar consumes no space and preserves route parameters. Use identical shimmer geometry and timing in both themes. Inspect intermediate frames for unchanged gaps and backgrounds. During Preview verify the original pending path. During Apply exercise actual pending through ready, empty and failure fallback whenever possible. Forced preview cannot verify real requests.
5. **Supply evidence per check.** Use synthetic data or existing test capabilities in isolated development. Never write real business data or commit screenshots or sensitive details. Mark only observed passes.
   - Hold the container and pre-load signals constant. Use at least two mock datasets varying count, order, length, optional fields and expansion. Confirm the real UI changes. Compare generation inputs and outputs for stable Estimated node types, counts, order, relative geometry and gaps. Check beyond a single cached template. Independently test a field confirmed present in advance.
   - Check leaks of attachments, replies, badges, extra indents and expansion. Also check lost fixed structure against Original group by group, including rows, edges, media, spacing and alignment. Test known and unknown variants separately. For unknowns use valid counterexamples with consecutive same-side entries, reversed order and missing branches. Stability and equal height alone cannot establish correct structure. Check generation and published static assets where relevant.
   - Switch to Still and wait for transitions. Inspect base color, ancestors and pseudo-elements across themes and actual backgrounds. Compare interior opaque, nonoverlapping skeleton pixels away from edges. Check hover, focus and active states. Avoid media sampling. Restore the original animation afterward, defaulting initially to Shimmer.
   - Check all buttons by group for appearance, hit targets, keyboard and accessibility. Catch omissions, isolated exposed controls and duplicate events. Use safe local actions only. Switch Original → SkelEcho → Original and compare component instances, anchors, scroll, focus, input values, selection and expansion. Allow justified differences from loading or unknown structure. Hiding preview must preserve state.
6. **Limit local repair to two rounds.** Start each generation or adjustment at `repairs=0`. Inspect only affected layers, shared causes and neighboring states. Record expectation, measurement and cause, then add a counterexample. Fix only evidenced skeleton defects per round, increment the count and repeat failures under identical conditions, affected variants and neighboring breakpoints. Check Original restoration. Never change baselines, loosen assertions, skip cases or reset the count to hide failures. After two unsuccessful rounds or an unsafe repair, stop automatic edits, keep a reversible preview and report remaining differences. Group questions only for significant unresolved choices affecting subjects, structure or interaction. Avoid integration while verification remains incomplete.
7. **Report accurately.** Name reused design system variables and actual color values. For local tokens explain why existing colors were insufficient and give the variable and light/dark values. Justify exceptions by background and contrast. When reproducible issues are resolved or blocked, report coverage, issues, retests, intentional differences and gaps. Deliver the in-place preview. Without browser or data access, continue static and automated checks, identify missing observations and avoid claiming a visual pass.

Only for edits to the SkelEcho demo or its outputs, cover all 14 examples across Estimated templates, live scanning and Measured. Test the widest single-column and narrowest two-column layouts with actual viewports in addition to card widths. Regenerate templates and static SVGs after template changes and rerun tests. Keep repository tooling out of consumer dependencies.

## Verification and delivery

Consider translation-first, data-first, neither-ready and both-ready states. Check locale changes, missing keys, long translations, expired cache and load failures. Distinguish executed tests from reasoning about conditional branches.

Only for SkelEcho demo or output changes, run `npm run analyze` to validate decision format. Serve the local demo on port 47120. With production preview run `npm run build`, `npm run templates`, `npm run build`, `npm run generate`, `npm run build` and `npm test` in order. A development server can skip intermediate builds.

Switch between Estimated and Measured. Compare prebuilt templates, live layout, static SVGs and decisions. Check geometry, copy length, interaction changes and narrow-screen fallbacks. First paint must work independently of live data. Review Original, placeholders and loaded UI. Report changes, intentional choices, unverified boundaries and disputed decisions separately. For a request asking why, explain only.
