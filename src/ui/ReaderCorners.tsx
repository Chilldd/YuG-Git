import { Canvas } from "nsh";
import { dim, palette } from "../design/theme";

// 避免对整个滚动区逐帧执行圆角裁剪。四个静态小画布只覆盖边框圆角，
// 不参与布局、命中或滚动，也不需要订阅阅读区的尺寸。
export function ReaderCorners() {
  const r = dim.readerRadius;
  return (
    <>
      {([0, 1, 2, 3] as const).map((i) => {
        const right = i % 2 === 1;
        const bottom = i > 1;
        return (
          <Canvas
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              position: "absolute", pointerEvents: "none", width: r, height: r,
              ...(right ? { right: 0 } : { left: 0 }),
              ...(bottom ? { bottom: 0 } : { top: 0 }),
            }}
            draw={(ctx) => {
              ctx.translate(right ? r : 0, bottom ? r : 0);
              ctx.scale(right ? -1 : 1, bottom ? -1 : 1);
              ctx.beginPath();
              ctx.moveTo(0, r);
              ctx.arc(r, r, r, Math.PI, Math.PI * 1.5);
              ctx.lineTo(0, 0);
              ctx.closePath();
              ctx.fillStyle = palette().windowBg;
              ctx.fill();
            }}
          />
        );
      })}
    </>
  );
}
