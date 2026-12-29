import React, {createContext, useContext, useEffect, useRef, useState} from 'react'
import {
  AccessibilityInfo, Animated, Easing, I18nManager, Pressable, Text, View,
  useColorScheme, useWindowDimensions, type ViewStyle,
} from 'react-native'

const Sweep = createContext<Animated.Value | null>(null)

export function SkelEchoLoading({label, shimmer = true, children}: {
  label: string
  shimmer?: boolean
  children: React.ReactNode
}) {
  const progress = useRef(new Animated.Value(0)).current
  const [reduce, setReduce] = useState(true)
  useEffect(() => {
    let pending = true
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', value => {
      pending = false
      setReduce(value)
    })
    AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (pending) setReduce(value)
    }, () => {}) // Stay still if the OS setting is unavailable.
    return () => { pending = false; subscription.remove() }
  }, [])

  const active = shimmer && !reduce
  useEffect(() => {
    if (!active) return
    progress.setValue(0)
    const loop = Animated.loop(Animated.timing(progress, {
      toValue: 1, duration: 1600, easing: Easing.linear,
      useNativeDriver: true, isInteraction: false,
    }))
    loop.start()
    return () => loop.stop()
  }, [active, progress])

  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={label}
      accessibilityState={{busy: true}} pointerEvents="none">
      <Sweep.Provider value={active ? progress : null}>{children}</Sweep.Provider>
    </View>
  )
}

// Supply the host's semantic tint and shape, never an interactive child.
export function SkelEchoBlock({style, tint}: {style: ViewStyle; tint?: string}) {
  const sweep = useContext(Sweep)
  const dark = useColorScheme() === 'dark'
  const [width, setWidth] = useState(0)
  const direction = I18nManager.isRTL ? -1 : 1
  return (
    <View accessible={false} onLayout={e => setWidth(e.nativeEvent.layout.width)}
      style={[style, {overflow: 'hidden',
        backgroundColor: tint ?? (dark ? 'rgba(255,255,255,0.15)' : 'rgba(0,0,0,0.11)')}]}>
      {sweep && width > 0 && (
        <Animated.View style={{
          position: 'absolute', top: 0, bottom: 0, start: 0, width: width * 0.6,
          justifyContent: 'center', alignItems: 'center',
          transform: [{translateX: sweep.interpolate({
            inputRange: [0, 1], outputRange: [-0.6 * width * direction, width * direction],
          })}],
        }}>
          {[100, 78, 58, 40, 24, 12].map(percent => (
            <View key={percent} style={{position: 'absolute', width: `${percent}%`, height: '100%',
              backgroundColor: 'white', opacity: dark ? 0.016 : 0.075}} />
          ))}
        </Animated.View>
      )}
    </View>
  )
}

export function SkelEchoLine({fraction, lineHeight, tint}: {
  fraction: number; lineHeight: number; tint?: string
}) {
  const height = lineHeight * useWindowDimensions().fontScale
  return (
    <View style={{height, justifyContent: 'center', alignItems: 'flex-start', width: '100%'}}>
      <SkelEchoBlock tint={tint} style={{
        width: `${100 * Math.min(1, Math.max(0, fraction))}%`,
        height: height * 0.72, borderRadius: height * 0.18,
      }} />
    </View>
  )
}

// Keep this comparison host and its fixtures in a development-only module.
export function SkelEchoPreview({original, skeleton}: {
  original: () => React.ReactNode
  skeleton: (shimmer: boolean) => React.ReactNode
}) {
  const modes = ['Original', 'Shimmer', 'Still'] as const
  const [mode, setMode] = useState<typeof modes[number]>('Shimmer')
  const dark = useColorScheme() === 'dark'
  if (!__DEV__) return null
  return (
    <View>
      <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
        {modes.map(item => (
          <Pressable key={item} accessibilityRole="button" accessibilityState={{selected: mode === item}}
            onPress={() => setMode(item)} style={{padding: 12, minHeight: 48}}>
            <Text style={{color: dark ? 'white' : 'black', fontWeight: mode === item ? '700' : '400'}}>
              {item}
            </Text>
          </Pressable>
        ))}
      </View>
      {mode === 'Original' ? original() : skeleton(mode === 'Shimmer')}
    </View>
  )
}
