# Native Android with Jetpack Compose and Views

Read the [shared checks](native.md) first. Identify the host module, source set, flavor, minSdk, namespace, design system, build and test entry points. Inspect the actual branch used by the component. For Android screens drawn by React Native JS or TS components, follow the [React Native guide](react-native.md).

## Sync existing skeletons

Use the [sync workflow](sync.md). In Compose, swap content slots in the same side-effect-free layout composable. Check modifier order, weight, spans, lazy keys and window size variants. For Views, reuse constraints, dimensions and styles. Verify relevant `layout`, `layout-land` and width-qualified resources, includes, `GONE` spacing and recycling or rebinding. Check each subtree separately on mixed screens. Reserve first-preview and integration steps for new requests.

## Jetpack Compose

Prefer an existing or extracted presentation layer with pure UI parameters. Avoid creating ViewModels, navigation or database dependencies or launching real `LaunchedEffect` work in preview. Preserve modifier order, weight, arrangement, content padding, shape, clipping, window insets, lazy list keys and spans. In a bounded Row, allocate remaining width to the text Column first. Use resolved host line heights in sp. Avoid converting Unspecified or em directly to dp.

Adapt [SkelEchoCompose.kt](../assets/SkelEchoCompose.kt) in the host package as needed. It uses Foundation, animation and offscreen blending. Wrap only a small group of pure placeholders. Keep real buttons, ready labels and opaque card backgrounds outside the group. Use theme colors, respect reduced motion and verify still rendering at zero system animation scale. Use compatible host implementations on older versions.

Wrap `@Preview` in the host theme in the existing preview source set or `src/debug`. The example assumes a fixed avatar and two lines. Static tools can call `skeleton(false)` directly. Use interactive preview for mode switching.

```kotlin
@Preview
@Composable
private fun ProfileComparison() {
    val tint = if (isSystemInDarkTheme()) Color.White.copy(alpha = .15f)
        else Color.Black.copy(alpha = .11f)
    SkelEchoPreview(original = { ProfileRow(fixture) }) { animate ->
        SkelEchoLoading("Loading profile", shimmer = animate) {
            Row(Modifier.fillMaxWidth().padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                Spacer(Modifier.size(40.dp).background(tint, CircleShape))
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    SkelEchoLine(.6f, 20.sp, tint)
                    SkelEchoLine(.4f, 16.sp, tint)
                }
            }
        }
    }
}
```

## Traditional Views and XML

Follow existing XML, ViewBinding, custom View or Java/Kotlin conventions. Preserve constraint chains, dimension resources, start/end alignment, row backgrounds, RecyclerView item decorations and recycling. Check `GONE` and `goneMargin` when optional rows disappear. Avoid introducing Compose. Follow Compose inside ComposeView and Views inside AndroidView. Switch previews once at the outer level.

If the project has no skeleton, see [SkelEchoViews.kt](../assets/SkelEchoViews.kt) and [skelecho_row.xml](../assets/skelecho_row.xml). These examples target API 26+. Under `src/debug`, replace both the Kotlin package and the fully qualified XML class name. Put layouts in `res/layout`. For earlier APIs or Java projects use host patterns, shape drawables or still placeholders as needed. Keep minSdk unchanged. Adapt dimensions, colors and visible slots. Use a transparent group background and keep real controls outside. Localize a single root `contentDescription` and avoid repeated announcements per list row.

Check static layout in Layout Editor. Bind Original to independent local data in an existing debug Activity, Fragment or gallery. Mount only the selected child. Set the example root's `shimmer` to true for Shimmer and false for Still. Stop animations on exit, recycle and unbind. Reset state on reuse. Avoid externally accessible debug activities and changes to the production manifest. Use the project's variant isolation if main needs an entry point. Keep debug-only classes and resources out of main dependencies.

## Open and verify

Open the target Android Studio preview or existing debug entry. Use the project's Gradle wrapper to list actual modules and tasks. Run compilation, resource, unit or screenshot checks for the selected variant, such as `./gradlew :app:assembleDebug` for an existing app module. Check release variants for preview entries and fixtures without publishing or changing signing. Verify the emulator and application ID, choose explicitly across devices and protect personal device data. Close the tool window or return to the normal entry to exit.

Check font and display scaling, TalkBack, RTL, zero animation scale, scrolling, recycling and recreation. When only build tools are available, validate Kotlin and resources separately. Static XML validation cannot confirm custom View inflation. Report results using the shared checks.
