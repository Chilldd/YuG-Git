import SwiftUI

// Adapt to the host's fonts and colors. Use inside a column with a finite width.
struct SkelEchoLine: View {
    var fraction: CGFloat
    var font: Font = .body

    var body: some View {
        Text(verbatim: "M")
            .font(font)
            .lineLimit(1)
            .hidden()
            .frame(maxWidth: .infinity)
            .overlay(alignment: .leading) {
                GeometryReader { box in
                    RoundedRectangle(cornerRadius: box.size.height * 0.18)
                        .frame(width: box.size.width * min(1, max(0, fraction)),
                               height: box.size.height * 0.72)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                }
            }
            .accessibilityHidden(true)
    }
}

// Only pass passive placeholder shapes. Keep ready labels and controls outside.
struct SkelEchoLoading<Shapes: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var scheme
    @Environment(\.layoutDirection) private var direction
    var shimmer = true
    var tint: Color? = nil
    var label: LocalizedStringKey = "Loading"
    @ViewBuilder var shapes: () -> Shapes

    var body: some View {
        shapes()
            .foregroundStyle(tint ?? (scheme == .dark ? Color.white.opacity(0.15) : Color.black.opacity(0.11)))
            .overlay {
                if shimmer && !reduceMotion {
                    GeometryReader { box in
                        TimelineView(.animation(minimumInterval: 1.0 / 30)) { tick in
                            let phase = tick.date.timeIntervalSinceReferenceDate
                                .truncatingRemainder(dividingBy: 1.6) / 1.6
                            LinearGradient(colors: [.clear, .white.opacity(0.38), .clear],
                                           startPoint: .leading, endPoint: .trailing)
                                .frame(width: box.size.width * 0.6)
                                .offset(x: box.size.width * (phase * 1.6 - 0.6)
                                        * (direction == .rightToLeft ? -1 : 1))
                        }
                    }
                    .blendMode(.sourceAtop)
                }
            }
            .compositingGroup()
            .allowsHitTesting(false)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(label))
    }
}

#if DEBUG
// Use a dedicated fixture. Lift state that should survive a mode change into its host.
struct SkelEchoPreview<Original: View, Skeleton: View>: View {
    enum Mode { case original, shimmer, still }
    private var mode = State<Mode>(initialValue: .shimmer)
    @ViewBuilder var original: () -> Original
    @ViewBuilder var skeleton: (Bool) -> Skeleton

    var body: some View {
        VStack(spacing: 16) {
            Picker("SkelEcho", selection: mode.projectedValue) {
                Text("Original").tag(Mode.original)
                Text("Shimmer").tag(Mode.shimmer)
                Text("Still").tag(Mode.still)
            }
            .pickerStyle(.segmented)
            .padding(.horizontal)
            if mode.wrappedValue == .original {
                original()
            } else {
                skeleton(mode.wrappedValue == .shimmer)
            }
        }
    }
}
#endif
