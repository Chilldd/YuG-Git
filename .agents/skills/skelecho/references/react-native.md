# React Native on iOS and Android

Read the [shared checks](native.md) first. Trace entry points, Metro configuration, imports and runtime resolution of `.ios`, `.android`, `.native` and shared files. Check actual Expo Router, Expo development build or React Native CLI launch scripts. TSX, React dependencies or directory names alone are insufficient. For native targets skip DOM, CSS, browsers and web preview parameters.

## Sync existing skeletons

Use the [sync workflow](sync.md). Reuse pure View layouts, StyleSheet, theme and list column definitions. Trace the files Metro resolves for each platform. Check both platforms for shared edits and update only the relevant branch for platform-specific changes. Check font scaling, RTL, list keys and measurement caches. Preserve hook order. Reserve first-preview and integration steps for new requests.

## Build placeholders

- Reuse host Views, StyleSheet, theme and existing gradients or skeletons. If needed, adapt [SkelEcho.native.tsx](../assets/SkelEcho.native.tsx) and remove types for JS projects. The example uses core Animated, shared progress, system reduced-motion listeners and unmount cleanup. Limit view count in long lists. Clip animation to placeholder shapes. Keep `pointerEvents="none"` off interactive content.
- Preserve safe areas, list insets, separators, column counts and stable keys. Separate initial loading from the pagination footer. Give the text column `flex: 1` and allow shrinking before assigning proportional widths. Pass unscaled `lineHeight` to the template. Account for `allowFontScaling`, `maxFontSizeMultiplier` and existing scaling functions exactly once. Use `onLayout` to measure each shape locally. Verify platform fonts, image crops, RTL and orientation changes.
- Load previews through development entry points. Prefer existing Storybook, component galleries or developer menus. If none exists, guard a literal `require('./ProfilePreview')` inside a branch that requires both `__DEV__` and an explicit development switch. Keep normal startup unchanged. Avoid top-level fixture imports, conditional hooks and debug modules inside Expo Router's auto-registered routes. Verify the production bundle has no reachable debug entry, even if the button is hidden. Keep SkelEchoPreview and fixtures in the development module after integration.

This example assumes a guaranteed avatar and two text lines. Adapt the layout, theme and localization, and use offline fixtures. Both `original` and `skeleton` are render callbacks. Put hooks in separate components.

```tsx
<SkelEchoPreview
  original={() => <ProfileRow profile={fixture} />}
  skeleton={animate => (
    <SkelEchoLoading label="Loading profile" shimmer={animate}>
      <View style={{flexDirection: 'row', alignItems: 'center', padding: 16}}>
        <SkelEchoBlock style={{width: 40, height: 40, borderRadius: 20}} />
        <View style={{flex: 1, marginStart: 12}}>
          <SkelEchoLine fraction={0.6} lineHeight={20} />
          <SkelEchoLine fraction={0.4} lineHeight={16} />
        </View>
      </View>
    </SkelEchoLoading>
  )}
/>
```

## Open and verify

Use the lockfile, project scripts and existing Metro instance. Prefer configured simulators and development builds. In Expo, choose the existing Expo Go or development client according to native dependencies. For CLI projects use the existing iOS scheme or Android variant. Avoid automatic prebuild, eject, signing changes and global CLI installation. Exit via the developer menu or disable the debug switch and launch normally.

Run available type, component and bundling checks. Verify native rendering, VoiceOver or TalkBack, reduced-motion changes, list recycling and animation cleanup on each available platform. Specify coverage when only one platform runs. With only Jest or Metro, check state transitions, dependencies and cleanup and report device and simulator checks as unverified. Follow the shared delivery checks.
