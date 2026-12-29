// Example for API 26+. Adapt the package in both Kotlin and XML.
package example.skelecho

import android.animation.ValueAnimator
import android.content.Context
import android.content.res.Configuration
import android.graphics.*
import android.util.AttributeSet
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout

/** Wrap only decorative blocks. Keep the container background transparent. */
class SkelEchoViews @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {
    var shimmer = false
        set(value) {
            field = value
            updateAnimation()
        }
    private val highlight = Paint().apply {
        xfermode = PorterDuffXfermode(PorterDuff.Mode.SRC_ATOP)
    }
    private val matrix = Matrix()
    private var visibleToUser = false
    private var phase = 0f
    private val sweep = ValueAnimator.ofFloat(0f, 1f).apply {
        duration = 1600
        repeatCount = ValueAnimator.INFINITE
        interpolator = LinearInterpolator()
        addUpdateListener {
            phase = it.animatedValue as Float
            invalidate()
        }
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        visibleToUser = isVisible
        updateAnimation()
    }

    override fun onDetachedFromWindow() {
        visibleToUser = false
        sweep.cancel()
        super.onDetachedFromWindow()
    }

    private fun updateAnimation() {
        if (shimmer && visibleToUser && ValueAnimator.areAnimatorsEnabled()) {
            if (!sweep.isStarted) sweep.start()
        } else {
            sweep.cancel()
            invalidate()
        }
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        if (w > 0) highlight.shader = LinearGradient(
            0f, 0f, w * .6f, 0f, intArrayOf(0x00FFFFFF, 0x60FFFFFF, 0x00FFFFFF),
            null, Shader.TileMode.CLAMP,
        )
    }

    override fun dispatchDraw(canvas: Canvas) {
        if (!sweep.isRunning || width == 0) {
            super.dispatchDraw(canvas)
            return
        }
        val layer = canvas.saveLayer(0f, 0f, width.toFloat(), height.toFloat(), null)
        super.dispatchDraw(canvas)
        val t = if (layoutDirection == LAYOUT_DIRECTION_RTL) 1f - phase else phase
        matrix.setTranslate((1.6f * t - .6f) * width, 0f)
        highlight.shader.setLocalMatrix(matrix)
        canvas.drawPaint(highlight)
        canvas.restoreToCount(layer)
    }
}

open class SkelEchoBar @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null,
) : View(context, attrs) {
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG)
    var tint: Int? = null
        set(value) { field = value; invalidate() }

    protected open val radius get() = height * .18f

    override fun onDraw(canvas: Canvas) {
        val dark = resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK ==
            Configuration.UI_MODE_NIGHT_YES
        ink.color = tint ?: if (dark) 0x26FFFFFF else 0x1C000000
        canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), radius, radius, ink)
    }
}

class SkelEchoAvatar @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null,
) : SkelEchoBar(context, attrs) {
    override val radius get() = minOf(width, height) * .5f
}
