// Place in the host package. Keep the comparison UI in src/debug.
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.*

@Composable
internal fun SkelEchoLine(
    fraction: Float,
    lineHeight: TextUnit,
    tint: Color,
    modifier: Modifier = Modifier,
) {
    val height = with(LocalDensity.current) { lineHeight.toDp() }
    Box(modifier.fillMaxWidth().height(height), contentAlignment = Alignment.CenterStart) {
        Spacer(Modifier.fillMaxWidth(fraction.coerceIn(0f, 1f)).height(height * .72f)
            .background(tint, RoundedCornerShape(height * .18f)))
    }
}

// Only draw passive placeholders inside this group. Pass localized text.
@Composable
internal fun SkelEchoLoading(
    label: String,
    shimmer: Boolean,
    modifier: Modifier = Modifier,
    content: @Composable () -> Unit,
) {
    val sweep = if (shimmer) {
        val transition = rememberInfiniteTransition(label = "SkelEcho")
        val phase = transition.animateFloat(
            initialValue = -.6f, targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(1600, easing = LinearEasing)),
            label = "Sweep",
        )
        Modifier.graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
            .drawWithContent {
                drawContent()
                if (size.width > 0f) {
                    val start = size.width * if (layoutDirection == LayoutDirection.Rtl)
                        .4f - phase.value else phase.value
                    val brush = Brush.horizontalGradient(
                        listOf(Color.Transparent, Color.White.copy(alpha = .38f), Color.Transparent),
                        startX = start, endX = start + size.width * .6f,
                    )
                    drawRect(brush, blendMode = BlendMode.SrcAtop)
                }
            }
    } else Modifier

    Box(modifier.clearAndSetSemantics {
        contentDescription = label
        progressBarRangeInfo = ProgressBarRangeInfo.Indeterminate
    }.then(sweep)) { content() }
}

// Debug only. Put the host's @Preview on the fixture that calls this function.
@Composable
internal fun SkelEchoPreview(
    original: @Composable () -> Unit,
    skeleton: @Composable (Boolean) -> Unit,
) {
    val modes = listOf("Original", "Shimmer", "Still")
    var selected by remember { mutableIntStateOf(1) }
    val ink = if (isSystemInDarkTheme()) Color.White else Color.Black
    Column {
        Row(Modifier.fillMaxWidth().selectableGroup()) {
            modes.forEachIndexed { index, title ->
                Box(Modifier.weight(1f).heightIn(min = 48.dp)
                    .selectable(selected == index, role = Role.RadioButton) { selected = index },
                    contentAlignment = Alignment.Center) {
                    BasicText(title, style = TextStyle(color = ink,
                        fontWeight = if (selected == index) FontWeight.Bold else FontWeight.Normal))
                }
            }
        }
        if (selected == 0) original() else skeleton(selected == 1)
    }
}
