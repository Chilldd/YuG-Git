# Yug Git 品牌资源

基于最后确认的黑白 Logo 原图进行轮廓矢量化，保留原始造型、内部负空间、外框与节点位置。SVG 使用真实贝塞尔路径，不包含位图、字体、外部依赖。

## 目录

- `svg/logo-light.svg`：透明背景、纯黑标志，适用于浅色主题。
- `svg/logo-dark.svg`：透明背景、纯白标志，适用于深色主题。
- `svg/logo-currentcolor.svg`：使用 currentColor，内联 SVG 时可继承 CSS 文字颜色。
- `svg/app-light.svg`：黑标志 + 白色圆角底板，四角透明。
- `svg/app-dark.svg`：白标志 + #111111 圆角底板，四角透明。
- `png/`：以上四个固定颜色版本，分别提供 16、20、24、32、40、48、64、96、128、256、512、1024 px。
- `windows/app.ico`：默认深色底板应用图标。
- `windows/app-light.ico`、`windows/app-dark.ico`：两种带底板的应用图标。
- `windows/logo-light.ico`、`windows/logo-dark.ico`：无底板的透明图标。
- `preview.png`：资源预览及小尺寸样式。

所有 ICO 包含 16、20、24、32、40、48、64、96、128、256 px，32 位 RGBA PNG 图像。

## 使用建议

- 软件窗口、EXE 或安装包：优先使用 `windows/app.ico`。Windows 不会自动根据应用主题切换 EXE 的嵌入图标；如需主题切换，可在支持运行时设置窗口/托盘图标的 API 中主动选择对应资源。
- 软件标题栏、关于页面等：按主题选择 `logo-light.svg` 或 `logo-dark.svg`。若渲染器不支持 SVG，使用 `png/` 中相应尺寸的 PNG。
- Web/JSX：可以将 SVG 内联并通过 `color` 设置颜色；外部 `<img>` 引用的 SVG 不会继承宿主元素的 `currentColor`，这种情况下使用固定色版本。
- Logo 本身保持纯黑/白，不添加其他装饰；应用图标的圆角底板和安全留白是为系统图标显示新增的适配。
