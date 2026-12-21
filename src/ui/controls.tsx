import { Motion, feedback, pulse, spin, springMotion } from "./motion";
import {
  Canvas,
  Path2D,
  Text,
  View,
  computed,
  reduceMotion,
  signal,
  windowSize,
  type JSX,
  type ViewStyle,
  type Signal,
} from "nsh";
import {
  Button,
  Checkbox,
  DiffView,
  Input,
  Popover,
  Select as BaseSelect,
  type DiffSeparator,
  type DiffStats,
  type SelectItem,
} from "nsh/base";
import {
  border,
  controlSize,
  dim,
  fill,
  font,
  mono,
  monoFont,
  palette as c,
  row,
  tabular,
} from "../design/theme";

export type { DiffSeparator, DiffStats, SelectItem };

const paths = {
  down: "m6 9 6 6 6-6",
  fetch: "M12 3v10m-4-3 4 4 4-4M4 17v2q0 2 2 2h12q2 0 2-2v-2",
  pull: "M12 4v11m-4.5-4.5 4.5 4.5 4.5-4.5M5 20h14",
  push: "M12 20V9m-4.5 4.5 4.5-4.5 4.5 4.5M5 4h14",
  close: "M6 6l12 12M18 6 6 18",
  branch: "M6 3v12M9 18q9 0 9-9 M21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  folder: "M4 20h16q2 0 2-2V8q0-2-2-2h-8L9 3H4Q2 3 2 5v13q0 2 2 2Z",
  tree: "M3 4h6v5H3zM13 14h8v5h-8zM6 9v7h7M13 4h8v5h-8z",
  search: "M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0M17 17l5 5",
  star: "M12 2 15 8 22 9 17 14 18 21 12 18 6 21 7 14 2 9 9 8Z",
  trash: "M3 6h18M8 6V3h8v3M5 6l1 15h12l1-15M10 10v7M14 10v7",
  plus: "M5 12h14M12 5v14",
  check: "M20 6 9 17l-5-5",
  refresh: "M21 12a9 9 0 1 1-2.64-6.36L21 8m0-5v5h-5",
  error: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M15 9l-6 6M9 9l6 6",
  warn: "M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0ZM12 9v4M12 17h.01",
  info: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 16v-4M12 8h.01",
  success: "M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4 12 14.01l-3-3",
  blocked: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M4.93 4.93l14.14 14.14",
  worktree: "M4 5h6v5H4zM14 5h6v5h-6zM14 14h6v5h-6zM7 10v7h7M10 7.5h4",
  stash: "M3 7h18v3H3zM5 10v9a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-9M10 14h4",
  copy: "M9 9h10v10H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z",
  expand: "m7 9 5-5 5 5M7 15l5 5 5-5",
};

type IconName = keyof typeof paths;

const brandLogoPath =
  "M 515.733 943.977 C 531.270 943.911 546.841 943.802 562.330 943.996 C 577.081 944.181 591.759 944.641 606.418 942.528 C 621.078 940.416 635.719 935.730 648.319 928.180 C 660.920 920.629 671.479 910.213 681.991 899.779 C 724.563 857.521 766.359 814.960 808.689 772.573 C 830.115 751.118 851.679 729.707 872.931 708.315 C 883.298 697.879 893.590 687.449 904.349 677.027 C 915.107 666.606 926.331 656.195 931.103 642.570 C 933.728 635.077 934.401 626.612 932.285 618.472 C 930.362 611.072 926.134 603.940 920.720 599.108 C 909.893 589.445 894.323 588.982 879.264 588.884 C 864.206 588.786 849.658 589.052 834.971 589.132 C 820.284 589.212 805.458 589.105 790.647 589.054 C 760.283 588.948 729.979 589.074 699.741 589.090 C 670.240 589.105 640.802 589.014 610.975 589.036 C 602.772 589.042 594.541 589.057 587.053 591.648 C 580.246 594.003 574.054 598.488 568.980 603.969 C 558.831 614.931 553.155 629.879 554.803 644.639 C 556.450 659.399 565.421 673.972 577.743 680.861 C 590.065 687.749 605.738 686.954 620.914 686.576 C 652.025 685.801 681.044 686.779 711.612 686.538 C 726.523 686.421 741.803 686.014 756.700 686.262 C 760.425 686.324 764.125 686.427 765.350 687.606 C 766.574 688.786 765.323 691.042 763.528 693.452 C 759.938 698.273 754.175 703.709 748.558 709.084 C 725.529 731.124 704.963 752.141 684.055 773.648 C 673.856 784.139 663.575 794.748 652.847 805.321 C 642.119 815.895 630.943 826.435 618.157 832.990 C 591.944 846.430 558.958 843.129 528.719 842.536 C 513.969 842.247 499.871 842.602 485.058 842.969 C 470.245 843.336 454.715 843.716 440.497 840.112 C 425.568 836.329 412.085 828.154 400.233 818.179 C 388.945 808.678 379.137 797.545 369.163 786.597 C 349.214 764.702 328.601 743.552 308.284 722.132 C 287.458 700.177 266.944 677.938 247.597 654.476 C 238.159 643.031 229.000 631.296 223.509 617.746 C 218.018 604.196 216.195 588.831 217.570 573.978 C 219.014 558.381 223.984 543.348 232.342 530.494 C 240.302 518.252 251.334 507.986 262.094 497.704 C 283.613 477.141 304.041 456.513 325.196 435.560 C 331.014 429.799 336.886 424.012 342.994 418.021 C 345.770 415.298 348.595 412.533 350.663 411.783 C 352.732 411.033 354.046 412.299 354.629 415.056 C 355.212 417.813 355.065 422.060 354.931 426.130 C 354.797 430.200 354.675 434.092 354.625 437.897 C 354.526 445.507 354.718 452.766 354.867 460.063 C 355.465 489.253 355.384 519.051 355.840 548.629 C 356.080 564.158 356.467 579.626 356.533 595.195 C 356.549 598.902 356.547 602.614 355.363 605.748 C 354.179 608.882 351.813 611.437 349.317 614.002 C 344.326 619.131 338.814 624.296 334.248 630.126 C 315.985 653.448 312.856 687.418 325.108 714.207 C 337.665 741.665 366.382 761.579 396.360 763.387 C 425.607 765.151 456.053 749.681 472.504 725.333 C 488.955 700.985 491.410 667.760 478.670 640.899 C 475.485 634.184 471.350 627.866 465.818 622.709 C 460.286 617.552 453.357 613.555 449.587 607.981 C 445.818 602.407 445.209 595.255 445.007 587.945 C 444.805 580.636 445.010 573.168 445.117 565.723 C 445.557 535.199 444.349 505.066 444.284 474.830 C 444.268 467.455 444.321 460.074 444.230 452.785 C 444.185 449.140 444.104 445.518 443.866 441.485 C 443.629 437.452 443.236 433.008 443.326 429.352 C 443.381 427.158 443.610 425.249 444.191 424.041 C 444.579 423.236 445.123 422.743 445.827 422.590 C 446.883 422.360 448.297 422.894 449.877 423.808 C 450.930 424.417 452.057 425.195 453.198 426.001 C 458.906 430.036 464.981 434.796 470.948 439.511 C 495.414 458.842 518.067 477.412 542.779 495.321 C 554.834 504.058 567.379 512.637 576.512 523.808 C 581.079 529.394 584.792 535.628 589.418 541.316 C 594.043 547.004 599.581 552.146 605.670 556.385 C 630.633 573.768 664.856 575.993 692.231 563.141 C 718.939 550.603 739.130 523.716 742.948 494.635 C 746.861 464.826 733.573 432.713 709.442 414.672 C 685.900 397.072 652.036 392.866 625.060 404.636 C 617.641 407.873 610.743 412.318 604.279 417.311 C 601.341 419.581 598.492 421.964 595.613 422.720 C 592.734 423.477 589.823 422.607 586.924 420.972 C 581.126 417.702 575.371 411.373 569.511 406.346 C 563.651 401.318 557.686 397.592 551.950 393.222 C 546.213 388.853 540.706 383.840 534.892 379.191 C 529.078 374.543 522.958 370.259 516.554 365.541 C 513.352 363.183 510.080 360.716 508.621 358.462 C 507.746 357.109 507.524 355.833 507.944 354.722 C 508.223 353.981 508.788 353.313 509.527 352.726 C 513.221 349.792 521.264 348.878 529.125 348.175 C 561.353 345.292 590.506 345.940 620.564 346.180 C 649.889 346.414 680.077 346.259 709.520 345.961 C 724.978 345.804 740.230 345.607 755.830 346.050 C 770.687 346.471 785.859 347.472 800.109 344.600 C 803.671 343.881 807.176 342.921 809.973 340.726 C 812.771 338.531 814.861 335.101 815.785 331.368 C 816.710 327.635 816.469 323.598 815.143 320.222 C 813.817 316.845 811.406 314.127 808.951 311.423 C 799.131 300.607 788.603 290.006 778.076 279.516 C 735.441 237.032 692.812 196.360 650.801 152.982 C 629.536 131.026 608.430 108.376 581.826 94.709 C 555.872 81.375 524.686 76.591 495.637 82.718 C 480.387 85.935 465.726 92.160 452.864 100.727 C 440.614 108.886 429.997 119.169 419.449 129.518 C 398.351 150.216 377.528 171.174 356.758 192.195 C 314.699 234.763 272.857 277.590 230.552 319.858 C 209.139 341.254 187.608 362.506 166.440 384.281 C 145.788 405.524 125.483 427.265 111.624 453.175 C 97.420 479.732 89.989 510.669 90.539 541.021 C 91.076 570.632 99.210 599.686 113.007 625.629 C 127.149 652.221 147.240 675.544 167.719 698.053 C 187.698 720.013 208.047 741.197 228.390 762.529 C 269.585 805.727 310.760 849.529 352.324 892.473 C 363.100 903.607 373.902 914.683 386.731 923.410 C 398.949 931.721 413.006 937.902 427.424 940.993 C 441.843 944.084 456.624 944.087 471.397 944.076 C 486.171 944.065 500.937 944.041 515.733 943.977 Z M 408.488 738.399 C 388.746 740.795 367.567 732.499 354.988 717.285 C 342.874 702.635 338.734 681.568 344.034 663.030 C 346.684 653.761 351.694 645.124 358.593 638.372 C 362.307 634.737 366.570 631.648 370.592 628.620 C 374.040 626.025 377.312 623.474 379.260 620.194 C 383.481 613.088 381.490 602.559 380.653 592.539 C 379.815 582.518 380.133 573.007 380.286 563.483 C 380.899 525.388 378.888 487.101 379.256 448.373 C 379.440 429.009 380.219 409.534 377.769 391.588 C 377.392 388.827 376.939 386.102 374.843 384.449 C 373.271 383.210 370.775 382.574 368.524 381.843 C 364.022 380.382 360.501 378.544 357.079 376.050 C 349.663 370.648 342.710 362.173 338.596 353.142 C 322.140 317.022 351.108 272.020 388.866 266.824 C 407.745 264.226 428.822 271.580 441.828 285.524 C 448.331 292.496 452.816 301.116 454.971 310.474 C 457.126 319.832 456.950 329.928 455.726 339.060 C 455.349 341.870 454.873 344.589 455.895 346.839 C 456.662 348.527 458.271 349.952 459.984 351.350 C 463.411 354.147 467.251 356.839 470.943 359.528 C 478.943 365.354 486.247 371.163 493.672 377.096 C 508.521 388.961 523.852 401.323 538.940 412.996 C 554.027 424.668 568.870 435.651 584.302 448.957 C 588.457 452.539 592.654 456.289 596.401 457.310 C 598.007 457.747 599.530 457.682 600.870 456.681 C 602.209 455.680 603.364 453.742 604.601 451.866 C 609.959 443.736 616.849 436.774 625.011 431.784 C 641.965 421.420 664.410 419.566 682.581 427.531 C 700.080 435.202 713.617 451.979 717.378 470.673 C 721.140 489.366 715.127 509.977 702.460 524.371 C 689.792 538.765 670.470 546.944 651.248 546.109 C 641.637 545.692 632.051 543.021 623.729 538.274 C 615.406 533.528 608.346 526.705 603.003 518.791 C 600.125 514.529 597.745 509.951 594.330 506.206 C 591.403 502.996 587.715 500.397 584.095 497.760 C 576.251 492.047 568.726 486.155 561.190 480.246 C 531.047 456.610 500.738 432.711 470.284 409.552 C 462.085 403.317 453.875 397.136 446.037 390.063 C 442.118 386.526 438.292 382.767 433.610 380.968 C 429.598 379.426 424.956 379.325 422.394 381.719 C 419.405 384.513 419.245 390.703 419.310 396.228 C 419.366 400.963 419.588 405.209 419.739 409.525 C 420.067 418.877 420.064 428.559 420.100 438.208 C 420.243 476.805 421.013 514.881 421.137 553.416 C 421.198 572.683 421.098 592.066 421.871 610.899 C 422.078 615.969 422.350 621.000 426.252 623.769 C 427.924 624.955 430.264 625.726 432.406 626.668 C 434.548 627.610 436.492 628.722 438.348 629.963 C 446.387 635.344 452.750 643.156 456.817 651.888 C 464.952 669.353 463.902 690.501 454.538 707.186 C 445.175 723.870 427.498 736.092 408.488 738.399 Z";

export function BrandLogo(p: { size?: number; color?: string; id?: string }) {
  const dimSize = () => p.size ?? 18;
  return (
    <Canvas
      testID={p.id}
      accessibilityLabel="Yug Git"
      style={{
        width: dimSize(),
        height: dimSize(),
        pointerEvents: "none",
      }}
      draw={(ctx) => {
        const scale = dimSize() / 1024;
        ctx.scale(scale, scale);
        ctx.fillStyle = p.color ?? c().ink;
        ctx.fill(new Path2D(brandLogoPath), "evenodd");
      }}
    />
  );
}

export function Icon(p: {
  name: IconName;
  size?: number;
  color?: string;
  rotate?: boolean;
  solid?: boolean;
  busy?: boolean;
}) {
  const dimSize = () => p.size ?? (p.name === "check" ? 10 : 14);
  return (
    <Canvas
      style={{
        width: dimSize(),
        height: dimSize(),
        pointerEvents: "none",
        ...(p.rotate !== undefined
          ? {
              ...springMotion("chevron"),
              transform: p.rotate ? "rotate(-90deg)" : "rotate(0deg)",
            }
          : {}),
        ...(p.busy ? (p.name === "refresh" ? spin("refresh") : pulse("busy")) : {}),
      }}
      draw={(ctx) => {
        const scale = dimSize() / 24;
        ctx.scale(scale, scale);
        ctx.strokeStyle = p.color ?? c().ink2;
        ctx.lineWidth = p.name === "check" ? 2.8 : 1.65;
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        const path = new Path2D(paths[p.name]);
        ctx.stroke(path);
        if (p.solid) {
          ctx.fillStyle = p.color ?? c().accent;
          ctx.fill(path);
        }
      }}
    />
  );
}

export function Btn(p: {
  id?: string;
  label?: string;
  labelLineHeight?: number;
  tip?: string;
  icon?: IconName;
  dot?: string;
  weight?: number;
  busy?: boolean;
  selected?: boolean;
  main?: boolean;
  framed?: boolean;
  disabled?: boolean;
  onPress?: () => void;
  style?: ViewStyle;
  color?: string;
  size?: number;
  density?: keyof typeof controlSize;
  children?: JSX.Element;
}) {
  const ink = () => p.color ?? (p.main ? c().ctaInk : p.selected ? c().ink : c().ink2);
  const density = () => (p.density ? controlSize[p.density] : undefined);
  return (
    <Button
      testID={p.id ?? p.tip}
      accessibilityLabel={p.tip ?? p.label}
      tooltip={p.tip}
      onPress={p.onPress}
      disabled={p.disabled}
      style={{
        ...row,
        justifyContent: "center",
        gap: 6,
        height: density()?.height ?? dim.control,
        minHeight: 0,
        paddingHorizontal: density()?.paddingHorizontal ?? (p.label ? 10 : 7),
        paddingVertical: 0,
        borderRadius: density()?.radius ?? dim.radius,
        borderCurve: "continuous",
        borderWidth: p.framed || p.main ? 1 : 0,
        borderColor: p.main ? c().ctaBorder : p.framed ? c().line : "transparent",
        backgroundColor: p.main ? c().ctaBg : p.selected ? c().selected : "transparent",
        boxShadow: p.main ? c().ctaShadow : undefined,
        cursor: p.disabled ? "not-allowed" : "pointer",
        opacity: p.disabled ? 0.52 : 1,
        ...feedback("button"),
        ...p.style,
      }}
      hoverStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaHover : p.selected ? c().selected : c().hover,
              borderColor: p.main ? c().ctaBorder : p.framed ? c().lineStrong : "transparent",
            }
      }
      activeStyle={
        p.disabled
          ? undefined
          : {
              backgroundColor: p.main ? c().ctaActive : c().softActHover,
              boxShadow: p.main ? c().ctaActiveShadow : p.framed ? c().controlActiveShadow : undefined,
              opacity: 0.94,
              transform: reduceMotion() ? undefined : p.label ? "scale(0.975)" : "scale(0.94)",
            }
      }
      focusVisibleStyle={{ outlineWidth: 1.5, outlineOffset: 1, outlineColor: c().accentBorder }}
    >
      {p.dot ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: p.dot,
          }}
        />
      ) : null}
      {p.icon ? <Icon name={p.icon} color={ink()} busy={p.busy} /> : null}
      {p.label ? (
        <Text
          style={{
            numberOfLines: 1,
            ...font(p.size ?? 12.5, ink()),
            lineHeight: p.labelLineHeight ?? Math.round((p.size ?? 12.5) * 1.2),
            textAlignVertical: "center",
            fontWeight: p.weight ?? (p.main || p.selected ? 500 : 400),
            flexShrink: 1,
            ...tabular,
          }}
        >
          {p.label}
        </Text>
      ) : null}
      {p.children}
    </Button>
  );
}

export function Kbd(p: { label: string }) {
  return (
    <View
      style={{
        paddingHorizontal: 5,
        paddingVertical: 1.5,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        backgroundColor: "transparent",
        borderWidth: 1,
        borderColor: c().lineSoft,
      }}
    >
      <Text
        style={{
          ...monoFont(10.5, c().ink3),
          lineHeight: 12,
          fontWeight: 400,
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

export function Search(p: {
  value: Signal<string>;
  hint: string;
  id?: string;
  submit?: () => void;
  focus?: boolean;
}) {
  return (
    <View
      style={{
        ...row,
        ...border(dim.radiusMd),
        height: controlSize.lg.height,
        borderColor: c().line,
        paddingHorizontal: 10,
        gap: 8,
        backgroundColor: c().canvas,
        ...feedback("field", "border-color, background-color"),
      }}
      focusWithinStyle={{
        borderColor: c().accent,
      }}
    >
      <Icon name="search" size={13} color={c().ink3} />
      <Input
        testID={p.id}
        value={p.value()}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...font(12.5, c().ink),
          lineHeight: 16,
          textAlignVertical: "center",
          placeholderColor: c().ink3,
          caretColor: c().accent,
          height: "100%",
          padding: 0,
          borderWidth: 0,
          backgroundColor: "transparent",
          outlineWidth: 0,
        }}
        focusVisibleStyle={{ outlineWidth: 0 }}
      />
      {p.value() ? (
        <Btn
          icon="close"
          tip="清空搜索"
          color={c().ink3}
          style={{
            width: controlSize.xs.height,
            height: controlSize.xs.height,
            paddingHorizontal: 0,
            borderRadius: dim.radiusXs,
            flexShrink: 0,
          }}
          onPress={() => p.value.set("")}
        />
      ) : null}
    </View>
  );
}

export function TextField(p: {
  value: Signal<string>;
  hint?: string;
  id?: string;
  accessibilityLabel?: string;
  disabled?: boolean;
  mono?: boolean;
  focus?: boolean;
  submit?: () => void;
  style?: ViewStyle;
}) {
  return (
    <View
      style={{
        ...row,
        ...border(dim.radiusMd),
        height: controlSize.lg.height,
        borderColor: c().line,
        paddingHorizontal: 10,
        backgroundColor: p.disabled ? c().surface : c().canvas,
        opacity: p.disabled ? 0.6 : 1,
        ...feedback("field", "border-color, background-color"),
        ...p.style,
      }}
      focusWithinStyle={
        p.disabled
          ? undefined
          : {
              borderColor: c().accent,
            }
      }
    >
      <Input
        testID={p.id}
        accessibilityLabel={p.accessibilityLabel ?? p.hint}
        value={p.value()}
        disabled={p.disabled}
        autoFocus={p.focus}
        placeholder={p.hint}
        onSubmit={p.submit}
        onChange={(e) => p.value.set(e.value)}
        style={{
          ...fill,
          ...(p.mono ? monoFont(12.5, c().ink) : font(12.5, c().ink)),
          lineHeight: 16,
          textAlignVertical: "center",
          placeholderColor: c().ink3,
          caretColor: c().accent,
          height: "100%",
          padding: 0,
          borderWidth: 0,
          backgroundColor: "transparent",
          outlineWidth: 0,
        }}
        focusVisibleStyle={{ outlineWidth: 0 }}
      />
    </View>
  );
}

export function Select(p: {
  id?: string;
  items: SelectItem[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  accessibilityLabel?: string;
  density?: "sm" | "md" | "lg";
  width?: number;
  style?: ViewStyle;
}) {
  const density = () => controlSize[p.density ?? "md"];
  const selectedItem = computed(() => p.items.find((item) => item.value === p.value));
  const label = () => selectedItem()?.title ?? p.placeholder ?? "请选择";
  const enterFrom = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: `inset(0 0 10% 0 round ${dim.radiusOverlay}px)`,
        };
  const exitTo = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: `inset(0 0 8% 0 round ${dim.radiusOverlay}px)`,
          ...feedback("popupExit", "opacity, clip-path"),
        };
  return (
    <BaseSelect
      testID={p.id}
      items={p.items}
      value={p.value}
      disabled={p.disabled}
      placeholder={p.placeholder}
      accessibilityLabel={p.accessibilityLabel ?? p.placeholder}
      onChange={(e) => {
        if (e.value !== null) p.onChange(e.value);
      }}
      placement="bottom"
      align="start"
      offset={6}
      margin={dim.overlayMargin}
      cover={false}
      popupStartingStyle={enterFrom()}
      popupEndingStyle={exitTo()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 4,
        minWidth: p.width ?? 140,
        maxWidth: Math.max(220, windowSize().width - dim.overlayMargin * 2),
        overflow: "hidden",
        opacity: 1,
        clipPath: `inset(0 0 0 0 round ${dim.radiusOverlay}px)`,
        ...feedback("popup", "opacity, clip-path"),
      }}
      listStyle={{
        maxHeight: Math.min(280, Math.max(120, windowSize().height - dim.overlayMargin * 2 - 120)),
      }}
      itemClass="group rounded-[6px] focus:bg-muted selected:bg-muted/70 disabled:opacity-45"
      itemStyle={{
        ...row,
        height: 30,
        paddingHorizontal: 10,
        ...font(12.5, c().ink),
        lineHeight: 16,
      }}
      groupStyle={{
        paddingHorizontal: 10,
        paddingTop: 6,
        paddingBottom: 3,
      }}
      trigger={
        <View
          style={{
            ...row,
            ...border(density().radius),
            height: density().height,
            paddingHorizontal: density().paddingHorizontal,
            gap: 6,
            borderColor: c().line,
            backgroundColor: p.disabled ? c().surface : c().canvas,
            opacity: p.disabled ? 0.55 : 1,
            cursor: p.disabled ? "not-allowed" : "pointer",
            ...(p.width !== undefined ? { width: p.width } : {}),
            ...feedback("field", "border-color, background-color"),
            ...p.style,
          }}
          hoverStyle={p.disabled ? undefined : { borderColor: c().lineStrong, backgroundColor: c().hover }}
          focusVisibleStyle={{ outlineWidth: 1.5, outlineOffset: 1, outlineColor: c().accentBorder }}
        >
          <Text
            style={{
              ...fill,
              ...font(12.5, selectedItem() ? c().ink : c().ink3),
              lineHeight: 16,
              fontWeight: 500,
              numberOfLines: 1,
            }}
          >
            {label()}
          </Text>
          <Icon name="down" size={12} color={c().ink3} />
        </View>
      }
    />
  );
}

export function CodeDiffView(p: {
  patch: string;
  language?: string;
  layout?: "split" | "unified";
  softWrap?: boolean;
  onStatsChange?: (stats: DiffStats) => void;
  renderSeparator?: (sep: DiffSeparator) => JSX.Element;
  style?: ViewStyle;
}) {
  return (
    <DiffView
      style={{ ...fill, ...p.style }}
      patch={p.patch}
      language={p.language}
      layout={p.layout ?? "unified"}
      softWrap={p.softWrap ?? false}
      indicators="classic"
      fontFamily={mono}
      fontSize={dim.code}
      lineHeight={dim.line}
      onStatsChange={p.onStatsChange ? (e) => p.onStatsChange!(e.stats) : undefined}
      renderSeparator={p.renderSeparator}
      styles={{
        side: { color: c().ink, backgroundColor: c().canvas },
        gutter: { backgroundColor: c().chrome, borderRightWidth: 1, borderColor: c().lineSoft },
        lineNumber: { color: c().ink3, fontSize: 11.5 },
        lineNumberAdded: { color: c().addInk },
        lineNumberDeleted: { color: c().delInk },
        content: { paddingHorizontal: 10 },
        lineAdded: { backgroundColor: c().addBg },
        lineDeleted: { backgroundColor: c().delBg },
        wordAdded: { backgroundColor: c().addHi, borderRadius: 3 },
        wordDeleted: { backgroundColor: c().delHi, borderRadius: 3 },
        indicatorAdded: { color: c().addInk },
        indicatorDeleted: { color: c().delInk },
        separator: { color: c().ink3, backgroundColor: c().surface },
        filler: { backgroundColor: c().chrome },
      }}
    />
  );
}

export function Flyout(p: {
  id: string;
  open: Signal<string>;
  width: number;
  trigger: JSX.Element;
  children: JSX.Element;
  above?: boolean;
  end?: boolean;
}) {
  const viewportWidth = () => Math.max(0, windowSize().width - dim.overlayMargin * 2);
  const viewportHeight = () => Math.max(0, windowSize().height - dim.overlayMargin * 2);
  const enterFrom = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: p.above
            ? `inset(12% 0 0 0 round ${dim.radiusOverlay}px)`
            : `inset(0 0 12% 0 round ${dim.radiusOverlay}px)`,
        };
  const exitTo = () =>
    reduceMotion()
      ? {}
      : {
          opacity: 0,
          clipPath: p.above
            ? `inset(10% 0 0 0 round ${dim.radiusOverlay}px)`
            : `inset(0 0 10% 0 round ${dim.radiusOverlay}px)`,
          ...feedback("popupExit", "opacity, clip-path"),
        };
  return (
    <Popover
      open={p.open() === p.id}
      onOpenChange={(e) => {
        if (e.open) p.open.set(p.id);
        else if (p.open() === p.id) p.open.set("");
      }}
      trigger={p.trigger}
      placement={p.above ? "top" : "bottom"}
      align={p.end ? "end" : "start"}
      offset={8}
      margin={dim.overlayMargin}
      popupStartingStyle={enterFrom()}
      popupEndingStyle={exitTo()}
      popupStyle={{
        ...border(dim.radiusOverlay),
        borderColor: c().lineStrong,
        width: Math.min(p.width, viewportWidth()),
        maxWidth: viewportWidth(),
        maxHeight: viewportHeight(),
        overflow: "hidden",
        backgroundColor: c().overlayBg,
        boxShadow: c().overlayShadow,
        padding: 10,
        gap: 8,
        opacity: 1,
        clipPath: `inset(0 0 0 0 round ${dim.radiusOverlay}px)`,
        ...feedback("popup", "opacity, clip-path"),
      }}
    >
      {p.children}
    </Popover>
  );
}

export function Check(p: {
  on: boolean;
  partial?: boolean;
  disabled?: boolean;
  tip?: string;
  toggle: () => void;
  label: string;
}) {
  const checked = () => p.on || p.partial;
  return (
    <Checkbox
      testID={p.label}
      accessibilityLabel={p.label}
      tooltip={p.tip}
      checked={p.on}
      indeterminate={p.partial}
      disabled={p.disabled}
      onChange={p.disabled ? undefined : p.toggle}
      style={{
        width: 14,
        height: 14,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: 3.5,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: checked() ? c().cbBg : c().cbBorder,
        backgroundColor: checked() ? c().cbBg : "transparent",
        opacity: p.disabled ? 0.42 : 1,
        cursor: p.disabled ? "not-allowed" : "pointer",
        ...feedback("field", "background-color, border-color, transform"),
      }}
      hoverStyle={p.disabled ? undefined : { borderColor: checked() ? c().cbBg : c().ink3 }}
      activeStyle={p.disabled || reduceMotion() ? undefined : { transform: "scale(0.88)" }}
      indicator={
        <View
          style={{
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
            opacity: checked() ? 1 : 0,
            transform: checked() ? "scale(1)" : "scale(0.45)",
            ...springMotion("check"),
          }}
        >
          {p.partial ? (
            <View
              style={{ width: 6.5, height: 1.5, borderRadius: 1, backgroundColor: c().cbInk, pointerEvents: "none" }}
            />
          ) : (
            <Icon name="check" size={9} color={c().cbInk} />
          )}
        </View>
      }
    />
  );
}

type Tone = "neutral" | "accent" | "add" | "del";

export function Badge(p: {
  label: string;
  tone?: Tone;
  mono?: boolean;
  bordered?: boolean;
  size?: number;
  weight?: number;
  style?: ViewStyle;
}) {
  const tone = () => p.tone ?? "neutral";
  const bg = () =>
    ({
      neutral: c().pillBg,
      accent: c().accentSoft,
      add: c().addBadgeBg,
      del: c().delBadgeBg,
    })[tone()];
  const fg = () =>
    ({
      neutral: c().ink2,
      accent: c().accent,
      add: c().addInk,
      del: c().delInk,
    })[tone()];
  const bc = () => (tone() === "accent" ? c().accentBorder : c().line);
  const textStyle = () =>
    p.mono ? monoFont(p.size ?? 11, fg()) : { ...font(p.size ?? 11, fg()), ...tabular };
  return (
    <View
      style={{
        paddingHorizontal: 6.5,
        paddingVertical: 2,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: bg(),
        ...feedback("field", "background-color, border-color"),
        ...(p.bordered ? { borderWidth: 1, borderColor: bc() } : {}),
        ...p.style,
      }}
    >
      <Text
        style={{
          ...textStyle(),
          lineHeight: Math.round((p.size ?? 11) * 1.2),
          fontWeight: p.weight ?? 500,
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

export function DiffStat(p: { added: number; deleted: number; size?: number }) {
  const size = () => p.size ?? 12;
  const lineHeight = () => Math.max(17, Math.round(size() * 1.3));
  return (
    <View style={{ ...row, gap: 6, flexShrink: 0 }}>
      <Text style={{ ...monoFont(size(), c().addInk), lineHeight: lineHeight(), fontWeight: 500, numberOfLines: 1 }}>
        {"+" + p.added}
      </Text>
      <Text style={{ ...monoFont(size(), c().delInk), lineHeight: lineHeight(), fontWeight: 500, numberOfLines: 1 }}>
        {"−" + p.deleted}
      </Text>
    </View>
  );
}

export function StatusCodeMark(p: { label: string; tone?: Tone; emphasize?: boolean; blocked?: boolean }) {
  const tone = () => p.tone ?? "neutral";
  const fg = () =>
    ({
      neutral: c().ink3,
      accent: c().accent,
      add: c().addInk,
      del: c().delInk,
    })[tone()];
  return (
    <View
      style={{
        ...row,
        width: p.blocked ? undefined : 22,
        minWidth: 22,
        height: 18,
        paddingHorizontal: p.blocked ? 4 : 0,
        gap: p.blocked ? 3 : 0,
        borderRadius: dim.radiusSm,
        borderCurve: "continuous",
        borderWidth: p.blocked ? 1 : 0,
        borderColor: p.blocked ? fg() : "transparent",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 0,
        backgroundColor: p.emphasize || p.blocked ? c().delBadgeBg : "transparent",
      }}
    >
      {p.blocked ? <Icon name="blocked" size={10} color={fg()} /> : null}
      <Text
        style={{
          ...monoFont(11, fg()),
          lineHeight: 13,
          fontWeight: 600,
          textAlign: "center",
          numberOfLines: 1,
        }}
      >
        {p.label}
      </Text>
    </View>
  );
}

// 首次测量或恢复初始选择时直接定位，用户选择后再启用弹簧过渡。
export function indicatorSelection<T extends number | string | boolean>(active: () => T, select: (key: T) => void) {
  const initial = active();
  const moved = signal(false);
  return {
    animate: () => moved() || (initial !== "" && active() !== initial),
    select(key: T) {
      moved.set(true);
      select(key);
    },
  };
}

export function SlidingUnderline(p: {
  rect?: { x: number; width: number };
  inset?: number;
  left?: number;
  bottom?: number;
  animate?: boolean;
}) {
  const inset = () => p.inset ?? 0;
  const x = () => (p.rect?.x ?? 0) + inset();
  const width = () => Math.max(0, (p.rect?.width ?? 0) - 2 * inset());
  let lastRect: { x: number; width: number } | undefined;
  const animate = () => {
    const rect = p.rect;
    const moved = p.animate !== false && rect !== undefined && lastRect !== undefined;
    lastRect = rect;
    return moved;
  };
  return (
    <View
      style={{
        position: "absolute",
        bottom: p.bottom ?? 0,
        left: p.left ?? 0,
        width: 100,
        height: 2,
        borderRadius: 1,
        backgroundColor: c().accent,
        transformOrigin: "left center",
        transform: `translateX(${x()}px) scaleX(${width() / 100})`,
        opacity: p.rect ? 1 : 0,
        pointerEvents: "none",
        ...(animate() ? springMotion("indicator") : {}),
      }}
    />
  );
}

export function Segmented(p: { options: readonly string[]; active: number; onSelect: (index: number) => void }) {
  const rects = signal<Record<number, { x: number; width: number }>>({});
  const selection = indicatorSelection(() => p.active, (i) => p.onSelect(i));
  const activeRect = computed(() => rects()[p.active]);
  const baseWidth = () => rects()[0]?.width || activeRect()?.width || 1;
  return (
    <View
      style={{
        ...row,
        backgroundColor: c().hover,
        borderRadius: dim.radius,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: c().lineSoft,
        padding: 2,
      }}
    >
      <View style={{ ...row, gap: 2 }}>
        <View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            borderRadius: dim.radiusSm,
            borderCurve: "continuous",
            backgroundColor: c().surfaceElevated,
            boxShadow: c().segmentShadow,
            width: baseWidth(),
            transformOrigin: "left center",
            transform: `translateX(${activeRect()?.x ?? 0}px) scaleX(${(activeRect()?.width ?? 0) / baseWidth()})`,
            opacity: activeRect() ? 1 : 0,
            pointerEvents: "none",
            ...(selection.animate() ? springMotion("indicator") : {}),
          }}
        />
        {p.options.map((label, i) => (
          <View
            onLayout={(e) => {
              const { x } = e.bounds.origin;
              const { width } = e.bounds.size;
              const prev = rects()[i];
              if (!prev || Math.abs(prev.x - x) > 0.5 || Math.abs(prev.width - width) > 0.5) {
                rects.set({ ...rects(), [i]: { x, width } });
              }
            }}
          >
            <Btn
              label={label}
              size={12}
              density="xs"
              style={{
                paddingHorizontal: 9,
                borderWidth: 0,
                backgroundColor: "transparent",
                boxShadow: undefined,
              }}
              selected={p.active === i}
              onPress={() => selection.select(i)}
            />
          </View>
        ))}
      </View>
    </View>
  );
}

export type BannerTone = "success" | "info" | "warn" | "danger";

export function bannerPalette(tone: BannerTone) {
  const colors = c();
  switch (tone) {
    case "success":
      return {
        bg: colors.successBg,
        border: colors.successBorder,
        ink: colors.successInk,
        accent: colors.addInk,
        icon: "success" as const,
        label: "成功",
      };
    case "info":
      return {
        bg: colors.infoBg,
        border: colors.infoBorder,
        ink: colors.infoInk,
        accent: colors.infoInk,
        icon: "info" as const,
        label: "提示",
      };
    case "danger":
      return {
        bg: colors.dangerBg,
        border: colors.dangerBorder,
        ink: colors.dangerInk,
        accent: colors.delInk,
        icon: "error" as const,
        label: "错误",
      };
    case "warn":
    default:
      return {
        bg: colors.warnBg,
        border: colors.warnBorder,
        ink: colors.warnInk,
        accent: colors.accent,
        icon: "warn" as const,
        label: "警告",
      };
  }
}

export function Banner(p: {
  tone?: BannerTone;
  label?: string;
  busy?: boolean;
  reveal?: boolean;
  style?: ViewStyle;
  children: JSX.Element | (JSX.Element | null)[];
}) {
  const tone = () => p.tone ?? "warn";
  const tokens = () => bannerPalette(tone());
  const boxStyle = (): ViewStyle => ({
    paddingHorizontal: dim.pad,
    paddingVertical: 10,
    backgroundColor: tokens().bg,
    borderBottomWidth: 1,
    borderColor: tokens().border,
    borderLeftWidth: 3,
    borderLeftColor: tokens().accent,
    ...(p.style ? { gap: 6 } : { ...row, gap: 8 }),
    ...p.style,
  });
  const content = (
    <>
      <View
        style={{
          ...row,
          gap: 5,
          flexShrink: 0,
          alignSelf: !p.style || p.style.flexDirection === "row" ? undefined : "flex-start",
        }}
      >
        <Icon
          name={p.busy ? "refresh" : tokens().icon}
          size={13}
          color={tokens().ink}
          busy={p.busy}
        />
        <Text
          style={{
            ...font(12, tokens().ink),
            fontWeight: 600,
            numberOfLines: 1,
          }}
        >
          {p.label ?? (p.busy ? "进行中" : tokens().label)}
        </Text>
      </View>
      {p.children}
    </>
  );
  return p.reveal ? (
    <Motion scene="reveal" style={boxStyle()}>
      {content}
    </Motion>
  ) : (
    <View style={boxStyle()}>{content}</View>
  );
}

export function ActiveBar(p: { inset?: number }) {
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        top: p.inset ?? 8,
        bottom: p.inset ?? 8,
        width: 2.5,
        borderRadius: 2,
        backgroundColor: c().accent,
        pointerEvents: "none",
      }}
    />
  );
}

// 列表共享单根滑动指示条，仅驱动 GPU transform / opacity，避免逐行销毁重建与重排。
export function SlidingActiveBar(p: {
  index: number;
  row: { height: number; marginBottom?: number };
  inset: number;
  left?: number;
}) {
  let lastY: number | undefined;
  let lastVisible = false;
  const visible = () => p.index >= 0;
  const currentY = () => p.index * (p.row.height + (p.row.marginBottom ?? 0)) + p.inset;
  const animate = () => {
    const shown = visible();
    const next = shown ? currentY() : undefined;
    const moved = lastY !== undefined && next !== undefined && next !== lastY;
    const revealed = !lastVisible && shown && lastY !== undefined;
    const hidden = lastVisible && !shown;
    lastVisible = shown;
    if (shown) lastY = next;
    return moved || revealed || hidden;
  };
  return (
    <View
      style={{
        position: "absolute",
        left: p.left ?? 8,
        top: 0,
        width: 2.5,
        height: p.row.height - 2 * p.inset,
        borderRadius: 2,
        backgroundColor: c().accent,
        opacity: visible() ? 1 : 0,
        transform: `translateY(${visible() ? currentY() : (lastY ?? 0)}px) scaleY(${visible() ? 1 : 0.25})`,
        pointerEvents: "none",
        ...(animate() ? springMotion("indicator") : {}),
      }}
    />
  );
}

export function EmptyState(p: {
  testID?: string;
  label: string;
  tone?: "muted" | "danger";
  divider?: boolean;
  actionId?: string;
  actionLabel?: string;
  onAction?: () => void;
  actionMain?: boolean;
  style?: ViewStyle;
  children?: JSX.Element | (JSX.Element | null)[];
}) {
  const ink = () => (p.tone === "danger" ? c().dangerInk : c().ink3);
  return (
    <View
      testID={p.testID}
      style={{
        alignItems: "center",
        justifyContent: "center",
        paddingHorizontal: 24,
        paddingVertical: 32,
        gap: 10,
        ...p.style,
      }}
    >
      {p.divider === false ? null : (
        <View style={{ width: 20, height: 1, backgroundColor: c().lineStrong }} />
      )}
      <Text style={{ ...font(12.5, ink()), textAlign: "center" }}>{p.label}</Text>
      {p.children}
      {p.actionLabel && p.onAction ? (
        <Btn
          id={p.actionId}
          label={p.actionLabel}
          size={12}
          density="sm"
          framed={!p.actionMain}
          main={p.actionMain}
          style={p.actionMain ? undefined : { backgroundColor: c().surface }}
          onPress={p.onAction}
        />
      ) : null}
    </View>
  );
}

export function PanelHeader(p: { style?: ViewStyle; children: JSX.Element | (JSX.Element | null)[] }) {
  return (
    <View
      style={{
        ...row,
        height: dim.subbar,
        paddingHorizontal: dim.pad,
        gap: 8,
        borderBottomWidth: 1,
        borderColor: c().line,
        ...p.style,
      }}
    >
      {p.children}
    </View>
  );
}

export function Skeleton(p: { code?: boolean; log?: boolean }) {
  return (
    <View style={{ ...fill, padding: dim.pad, overflow: "hidden", gap: p.code ? 11 : 18, ...pulse("skeleton") }}>
      {Array.from({ length: p.code ? 22 : 6 }, (_, i) => (
        <View style={{ ...row, gap: 12 }}>
          <View
            style={{
              width: p.code ? 28 : 14,
              height: p.code ? 11 : 14,
              borderRadius: 4,
              backgroundColor: c().pillBg,
            }}
          />
          <View style={{ gap: 6, width: (42 + ((i * 19) % 42) + "%") as `${number}%` }}>
            <View style={{ height: p.code ? 11 : 12, borderRadius: 4, backgroundColor: c().pillBg }} />
            {!p.code && !p.log ? (
              <View style={{ height: 9, width: "58%", borderRadius: 4, backgroundColor: c().surface }} />
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}
