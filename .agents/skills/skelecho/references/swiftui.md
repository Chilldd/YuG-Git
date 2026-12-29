# SwiftUI skeletons

Follow the target project. Record existing edits, the normal UI and loading behavior before first generation. Keep reviews read-only. Default to Estimated and use Original to compare loaded content. Whole-Text bounds, screenshots and `.redacted(reason: .placeholder)` cannot establish per-line Measured widths. When measurement is requested, report only what reliable typesetting data supports.

## Sync existing skeletons

Use the [sync workflow](sync.md). Let one Stack, Grid or Layout arrange both states. Swap leaves with ViewBuilder slots or pure presentation subviews. Trace modifier order, layout priority, Dynamic Type, environment and size classes. Check view identity in both states and avoid starting tasks twice. Reserve first-preview and integration steps for new requests.

## Derive layout from the component

1. Read callers, `body`, subviews, state, requests and localization dependencies. Confirm actual target, deployment version, Swift version, theme, previews and tests. Directory names alone cannot establish API availability. Distinguish initial load, cache refresh, pagination, empty results, failure and retry. Preserve ready headings, valid cache and safe controls. Wait for data and translations when both are required. Zero and false are valid results.
2. Keep guaranteed avatars, covers and fallback slots at their original sizes. Omit unknown attachments, badges, replies, expansion states and left/right choices with their exclusive gaps unless an early signal or user budget determines them. A fixture cannot establish their presence. Repeat list rows by available space or product budget. Keep one stable template per variant. Avoid dummy business objects, image loading and duplicate request-bearing views for measurement.
3. Separate layout, hit areas and drawing bounds. Reuse Stack, Grid, List row insets, alignment, proportions, spacing, radii, clipping and modifier order. Fill visible bodies only. Leave transparent padding, contentShape and safe areas clear. Draw backed labels once. Subtract fixed columns and gaps before estimating in the text column. Reserve line height for the font and wrapping budget. Start primary and secondary widths at 60% and 40%. Fill paragraph lines except the shorter last line. Use leading/trailing and scalable fonts. Avoid absolute screen coordinates and GeometryReader expansion in unbounded scroll directions.
4. Reuse skeleton components and semantic colors. Keep tints consistent on matching surfaces. Animate only placeholders and stay still with reduced motion. Disable placeholder taps and prevent covered actions from firing. Give each independent region one localized VoiceOver loading announcement. Hide decoration and repeated rows from accessibility. Preserve ready controls' focus and semantics. Inspect broad redaction for sample-length leaks, hidden ready content or active buttons.

## Development preview

Reuse a preview in the original file, debug gallery or isolated fixture. Follow existing `#Preview` or `PreviewProvider` conventions and preserve existing previews. Put new previews, fixtures and unintegrated skeletons behind `#if DEBUG` or in an equivalent development target. Check Release excludes the entry. Keep production state, cache, networking, signing and shared schemes unchanged. Inject local side-effect-free fixtures, environment values and dependencies.

If needed, adapt [SkelEcho.swift](../assets/SkelEcho.swift) for iOS 15 or macOS 12 and later. Copy necessary declarations into the target once, avoid naming collisions and keep the installation path out of the project. Supply the outer DEBUG guard during preview. For earlier targets follow host compatibility patterns, using static Shape if necessary. Default tints assume plain surfaces, with 11% black in light mode and 15% white in dark mode. Replace them with verified host colors. Localize loading and toolbar labels.

This example assumes a fixed avatar and two lines. Use the real layout and original component fixture. Mount one toolbar at the isolated preview root. Switching recreates example branches, so lift persistent state above them. Preserve production view identity and lifecycle.

```swift
#if DEBUG
private struct RowComparison: View {
    var body: some View {
        SkelEchoPreview {
            ProfileRow(profile: .preview)
        } skeleton: { animate in
            SkelEchoLoading(shimmer: animate, label: "Loading profile") {
                HStack(spacing: 12) {
                    Circle().frame(width: 40, height: 40)
                    VStack(alignment: .leading, spacing: 4) {
                        SkelEchoLine(fraction: 0.6, font: .headline)
                        SkelEchoLine(fraction: 0.4, font: .subheadline)
                    }
                }
                .padding()
            }
        }
    }
}

private struct RowComparison_Previews: PreviewProvider {
    static var previews: some View { RowComparison() }
}
#endif
```

## Open and verify

- Open a runnable native preview when available. Use the target file's named Canvas preview and interactive mode. For Simulator or macOS interaction, prefer an existing debug entry. Only when needed and an app target exists, let a development-only root select the isolated preview with `ProcessInfo.processInfo.arguments.contains("-skelecho")`. Leave every other path unchanged. Construct fixtures inside that branch only, preventing concurrent normal requests. Canvas declarations alone do not register launch arguments.
- Follow the project's build and test commands. For iOS, use `xcodebuild -list` with the actual workspace or project and `-showdestinations` for the scheme. Select a matching installed simulator, build Debug and launch using the built bundle ID and app path. The commands below assume an already booted development simulator and an app that implements the argument. Resolve variables from the project. Avoid replacing an active user instance, erasing data or installing on a physical device.

  ```sh
  xcrun simctl install "$udid" "$app"
  xcrun simctl launch "$udid" "$bundleID" -skelecho
  ```

- For a Swift package without an app, use host previews or target tests. If Xcode, destinations or macro plugins are missing, continue with available compilation, static checks and native snapshots. On macOS, ImageRenderer can inspect compatible pure SwiftUI views. Web simulations, syntax checks and macOS snapshots cannot verify iOS behavior.
- Compare Original and Still for outlines, spacing, text columns, tint and clipping. Check narrow widths, large type, themes, RTL, reduced motion, VoiceOver and interaction. Compare two fixtures varying length, count and optional content. Estimated must stay stable with identical pre-load conditions. Try Shimmer and return to Original. Check for duplicate requests, leftover shapes and accidental actions. Repair and retest. Distinguish observations from inferences.
- Report changed locations, color sources, preview name or launch steps, verified behavior and gaps. Close Canvas or restart normally without the launch argument to exit. Reuse and retest the entry for refinements. For “Keep preview only”, retain the development entry without integrating. For “Undo”, remove only this task's changes. Follow the main guide for the next choice.

## Apply after approval

If placement is unspecified, recommend the project convention and ask the user to choose that convention, a sibling file, the original file or a shared directory. Wait for their choice. Move the approved skeleton and required dependencies out of DEBUG. Keep toolbar, arguments and fixtures development-only. Use real loading signals. Preserve request triggers, navigation, scroll, focus, error and retry paths. If no reliable signal exists, keep the preview and report the gap. Avoid simulated timers. Without preview arguments, test initial load, success, empty, failure, retry, cached refresh and pagination. Check Release and the development preview, then report actual results.
