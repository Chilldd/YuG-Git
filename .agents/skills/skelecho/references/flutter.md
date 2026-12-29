# Flutter widget skeletons

Read the [shared checks](native.md) first. Verify the target package's `pubspec.yaml`, actual Flutter SDK including FVM, entry point, platform, flavor and callers. Work at the Dart widget layer even for Flutter Web. Avoid inferring Flutter layout from platform directories, browser canvas or the semantics tree.

## Sync existing skeletons

Use the [sync workflow](sync.md). Reuse Row, Flex, LayoutBuilder and SliverDelegate in the same pure widget or builder. Switch leaves by loading state. Trace breakpoints, Theme, TextScaler, Key, constraints and direction. Pump both states in widget tests and compare stable slots. Keep Future and Stream creation out of `build`. Reserve first-preview and integration steps for new requests.

## Match the component

- Read `build` and upstream state management. Distinguish waiting, stale data, errors and completion in FutureBuilder or StreamBuilder, or follow the project's state model. Keep new requests and subscriptions out of build. Preview switching must leave business Providers, Blocs, routes and caches untouched. Inject offline fixtures into Original. Keep persistent example state above the preview.
- Reuse theme, SafeArea, spacing, clipping, BoxConstraints and direction. After fixed columns and gaps in a Row, bound the text column with Expanded or Flexible. Set card widths in horizontal lists. Avoid vertical Expanded in vertically unbounded space. Preserve Sliver and Box boundaries, lazy building and stable keys. Append pagination placeholders at the end without rebuilding existing items.
- Prefer host skeletons. Otherwise adapt [skelecho.dart](../assets/skelecho.dart) without third-party packages. The example uses TextPainter line metrics, TextScaler and direction. Account for custom spacing, StrutStyle and local fonts. Supply `tint` from the host light or dark theme. Use the Material toolbar only on a bounded development page. Follow host controls and themes for Cupertino and custom apps.
- Wrap only small decorative groups in SkelEchoLoading. Keep backgrounds, ready text, controls and long lists outside. Announce each independent region once, sharing one hint across repeated rows. The example clips shimmer with ShaderMask, respects disableAnimations and TickerMode, and disposes its controller. Honor additional host motion preferences.

## Preview

Prefer an existing development gallery or Widgetbook. Otherwise use a separate debug Dart entry with host themes, fonts, localization and side-effect-free dependencies. Keep fixtures out of production `main.dart`. If an entry must be shared, check both `kDebugMode` and an explicit development flag before constructing test dependencies. An assert or dart-define alone is insufficient. Keep preview code separate from real loading.

The example assumes a fixed avatar and one title line. Use the real component, guaranteed slots and localized hint. Put one comparison in a bounded Scaffold body. Original and skeleton are lazy callbacks with identical outer constraints, margins and alignment.

```dart
Widget profileComparison(WidgetBuilder original) {
  return SkelEchoPreview(
    original: (context) => Align(
      alignment: AlignmentDirectional.topStart,
      child: original(context),
    ),
    skeleton: (context, animate) => Align(
      alignment: AlignmentDirectional.topStart,
      child: SkelEchoLoading(
        label: 'Loading profile',
        shimmer: animate,
        child: Row(
          children: [
            DecoratedBox(
              decoration: BoxDecoration(
                color: skelEchoTint(context),
                shape: BoxShape.circle,
              ),
              child: const SizedBox.square(dimension: 40),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: SkelEchoLine(
                fraction: .6,
                style: Theme.of(context).textTheme.titleMedium,
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
```

## Open and verify

1. Use the project toolchain and `flutter devices` to select a matching development device. For an existing separate entry, run `flutter run -d <device> -t <entry.dart>` with the project's flavor and required configuration. Use Chrome only for Flutter Web. Without a device, render with flutter_test. Avoid creating platform projects, upgrading the SDK or changing signing. Close the debug page or stop that run and restart the default entry to exit.
2. Check formatting of changed files, run `flutter analyze` and project tests. Cover narrow widths, text scaling, themes, RTL, semantics, switching and animation cleanup. Advance continuous shimmer by a fixed duration with `pump`. Use `pumpAndSettle` only once animation stops. Compare stable slots, optional gaps and overflow across fixtures in addition to checking builds.
3. Verify normal startup and release builds cannot enter preview. Report widget tests, platform rendering and physical screen reader checks separately. Follow the shared checks. After approval, preserve production loading sources, scroll position and interactions. Move only necessary placeholder components into production.
