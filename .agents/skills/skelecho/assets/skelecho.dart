import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Pass the host's skeleton token where available.
Color skelEchoTint(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark
    ? const Color(0x26FFFFFF)
    : const Color(0x1C000000);

/// Place in a bounded text column, e.g. Expanded inside a Row.
class SkelEchoLine extends StatelessWidget {
  const SkelEchoLine({
    super.key,
    required this.fraction,
    this.style,
    this.tint,
  }) : assert(fraction >= 0 && fraction <= 1);

  final double fraction;
  final TextStyle? style;
  final Color? tint;

  @override
  Widget build(BuildContext context) {
    final painter = TextPainter(
      text: TextSpan(style: DefaultTextStyle.of(context).style.merge(style)),
      textDirection: Directionality.of(context),
      textScaler: MediaQuery.textScalerOf(context),
      locale: Localizations.maybeLocaleOf(context),
    );
    final height = painter.preferredLineHeight;
    painter.dispose();
    return SizedBox(
      height: height,
      child: FractionallySizedBox(
        alignment: AlignmentDirectional.centerStart,
        widthFactor: fraction,
        heightFactor: .72,
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: tint ?? skelEchoTint(context),
            borderRadius: BorderRadius.circular(height * .18),
          ),
        ),
      ),
    );
  }
}

/// One localized loading announcement for a group of passive shapes.
class SkelEchoLoading extends StatelessWidget {
  const SkelEchoLoading({
    super.key,
    required this.label,
    required this.child,
    this.shimmer = true,
  });

  final String label;
  final Widget child;
  final bool shimmer;

  @override
  Widget build(BuildContext context) {
    final animate =
        shimmer &&
        !MediaQuery.disableAnimationsOf(context) &&
        TickerMode.of(context);
    return Semantics(
      container: true,
      label: label,
      excludeSemantics: true,
      child: AbsorbPointer(child: animate ? _Sweep(child: child) : child),
    );
  }
}

class _Sweep extends StatefulWidget {
  const _Sweep({required this.child});
  final Widget child;

  @override
  State<_Sweep> createState() => _SweepState();
}

class _SweepState extends State<_Sweep> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1600),
  )..repeat();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final direction = Directionality.of(context) == TextDirection.rtl ? -1 : 1;
    return AnimatedBuilder(
      animation: _controller,
      child: widget.child,
      builder: (context, child) {
        final center = (_controller.value * 3.2 - 1.6) * direction;
        return ShaderMask(
          blendMode: BlendMode.srcATop,
          shaderCallback: (bounds) => LinearGradient(
            begin: Alignment(center - .6, 0),
            end: Alignment(center + .6, 0),
            colors: const [
              Color(0x00FFFFFF),
              Color(0x60FFFFFF),
              Color(0x00FFFFFF),
            ],
          ).createShader(bounds),
          child: child,
        );
      },
    );
  }
}

// Keep this comparison host and its fixtures in the debug entry point.
enum _Mode { original, shimmer, still }

class SkelEchoPreview extends StatefulWidget {
  const SkelEchoPreview({
    super.key,
    required this.original,
    required this.skeleton,
  });

  final WidgetBuilder original;
  final Widget Function(BuildContext, bool shimmer) skeleton;

  @override
  State<SkelEchoPreview> createState() => _SkelEchoPreviewState();
}

class _SkelEchoPreviewState extends State<SkelEchoPreview> {
  _Mode mode = _Mode.shimmer;

  @override
  Widget build(BuildContext context) {
    if (!kDebugMode) return const SizedBox.shrink();
    return Column(
      children: [
        Wrap(
          spacing: 8,
          children: [
            for (final choice in _Mode.values)
              ChoiceChip(
                label: Text(
                  const ['Original', 'Shimmer', 'Still'][choice.index],
                ),
                selected: choice == mode,
                onSelected: (_) => setState(() => mode = choice),
              ),
          ],
        ),
        Expanded(
          child: mode == _Mode.original
              ? widget.original(context)
              : widget.skeleton(context, mode == _Mode.shimmer),
        ),
      ],
    );
  }
}
