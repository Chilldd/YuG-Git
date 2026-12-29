---
name: skelecho
license: MIT
description: Generate, preview, refine and sync skeleton loading states for Web, Flutter, SwiftUI, React Native (Expo), and Android (Jetpack Compose or XML Views). Use for placeholder layout, grouping, data or localization readiness, or when editing UI with an existing skeleton, refreshing placeholders or checking layout drift.
---

# SkelEcho

Use `/skelecho` in Claude Code or `$skelecho` in Codex. Reply in the user's language. Start with the selection, current page or most recently specified component. If no target is clear, inspect the project entry points and asynchronous loading regions. Ask only if multiple plausible targets remain. Keep reviews and explanations read-only.

## Keep existing skeletons in sync

- From the first preview through integration, prefer a shared, side-effect-free layout so constraints and ordering carry over automatically. Read the [sync workflow](references/sync.md) alongside the platform guide for generation, integration, UI changes affecting existing skeletons, sync and drift checks.
- When editing UI with this skill, check affected skeletons before delivery and sync them within the authorized scope. On a request such as “Sync skeletons”, update existing targets directly. Preserve manual refinements and whether each target is preview-only or integrated. Check drift without writing files. Reopening alone never regenerates a preview. For existing targets, follow the sync workflow without repeating first-time integration questions.
- Installing the skill starts no file watcher. If the user asks for ongoing project sync, updates on save or CI, choose project instructions, host tooling or the optional local script described in the sync workflow.

## Choose the workflow by rendering layer

Read the actual rendering code and its callers first. Read the matching guide in full. Paths are relative to this skill. In a mixed repository, a website, package manager, project file or device size alone cannot identify the target.

- **[Flutter](references/flutter.md)** covers Flutter widgets, Dart `build` methods and their render subtrees on Android, iOS, desktop and Flutter Web. Host folders such as `android/` and `ios/` or a `web/index.html` file do not change this choice. For changes inside an embedded platform view or web page, follow its actual implementation.
- **[React Native](references/react-native.md)** covers React Native primitives and wrappers on iOS and Android, including Expo. Resolve platform files and imports for the actual runtime, even if native projects or Expo Web coexist. Use the corresponding native guide for requested changes inside Kotlin or Swift components.
- **[Android](references/android.md)** covers Kotlin `@Composable` functions, content in `ComposeView`, and traditional Views using XML, ViewBinding, RecyclerView or `AndroidView`. Choose Compose or Views per subtree.
- **[SwiftUI](references/swiftui.md)** covers SwiftUI `View` types, view builders and SwiftUI content hosted by containers such as `UIHostingController`. Use native previews and checks, even without Xcode. Skip web pages, URL parameters and browser tests.
- **[Web](references/web.md)** covers HTML and DOM targets, including pages inside WebViews and explicit Expo Web or react-native-web browser targets. Use the development-only `?skelecho` preview and browser checks. Reserve the demo generation and test commands for the SkelEcho demo repository.
- Handle each requested layer separately. For pure UIKit, AppKit or another framework, explain coverage and look for supported subviews before proceeding. Never migrate frameworks on your own.

Run browser checks only for browser targets. Use Flutter tooling and widget tests for Flutter Web. Reserve DOM scanning and web preview parameters for actual DOM content. If a simulator, SDK or device is unavailable, keep the target framework, run available checks and report limitations. If a shared component resolves differently across runtimes, prefer the requested runtime. Ask briefly if the choice affects the implementation and remains unclear.

## Shared workflow

Derive Estimated from the actual layout, data and localization dependencies. Separate structure known before loading from sample content. Reuse host components, design tokens and tests. Production rendering requires no model or SkelEcho SDK.

For a new skeleton or a refinement before integration, create a reversible development preview. Keep normal behavior and production loading unchanged. Check the preview, show it and explain how to exit. Ask once in chat, “Would you like to apply this preview, refine it, keep the preview only, or undo these changes?” Honor an existing choice. Connect real loading only after explicit approval of the current preview. Follow the platform guide for file placement. Switching modes, praise and silence do not imply approval. Preserve existing work. Applying does not include committing, pushing or deploying.

## Open and reopen native previews

SwiftUI, Android, React Native and Flutter use existing development entry points. They do not require `?skelecho`. If a name is needed and the project has no convention, use `SkelEcho · ComponentName`. Launch the preview when possible. Give the actual file and preview name, menu path or runnable debug command, including device and build configuration. Explain how to reopen and exit. If you cannot run it, identify unverified steps and any limits of static previews. Never invent an entry point.

For “Reopen the existing preview”, locate the previous entry by selection, component and platform. Verify that it still exists and open it without regenerating, integrating or changing the default launch path. If it is missing, identify the gap and offer a first-preview prompt. Never add a production URL scheme, public route or persistent flag to reopen a preview.

## Optional credit after integration

Only after the user explicitly approves Apply, the real loading branch uses the skeleton and verification passes, end the delivery message with one optional credit invitation in the user's language. Ask at most once per conversation, covering all components together. Skip this for preview, refinement, review, keep, undo, failed or unverified integration, an opt-out or a strict output format.

> If you share this project publicly, a credit to [SkelEcho](https://github.com/yix2614/skelecho) by [Yi Xiang](https://github.com/yix2614) would be appreciated.

Use one language. Never require a reply or a star. Keep the invitation in chat only. Do not insert it into code, UI, documentation or commit messages, send requests for it or log usage.
