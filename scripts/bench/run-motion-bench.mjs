import { spawnSync } from "node:child_process";

// 在真实 Windows 原生窗口下运行动画性能基准，解析 nsh::fps 实时性能采样并输出汇总指标。
// 用法：node scripts/bench/run-motion-bench.mjs [--raw]

const showRaw = process.argv.includes("--raw");
const result = spawnSync(
  process.execPath,
  ["scripts/nsh.mjs", "test", "--target", "windows", "--fps", "-v", "bench/motion-bench.test.tsx"],
  { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
);

const output = (result.stdout ?? "") + (result.stderr ?? "");
if (result.status !== 0) {
  process.stderr.write(output);
  process.exit(result.status ?? 1);
}

const sections = output.split("info platform_windows::dev loading build 1").slice(1);
const names = [
  "bench-1: 高频切文件与统一并排 Diff 布局切换",
  "bench-2: 高频切页签、历史提交、仓库与弹层开关",
  "bench-3: 改动和历史视图连续切换仓库",
];

function avg(arr) {
  return Number((arr.reduce((sum, v) => sum + v, 0) / Math.max(1, arr.length)).toFixed(2));
}

function max(arr) {
  return Number(Math.max(0, ...arr).toFixed(2));
}

const summary = sections.map((sec, idx) => {
  const lines = sec.split(/\r?\n/).filter((line) => line.includes("info nsh::fps"));
  const rows = lines.map((line) => {
    const nums = (re) => {
      const m = line.match(re);
      return m ? m.slice(1).map(Number) : [];
    };
    return {
      raw: line.trim(),
      fps: nums(/fps (\d+)\/(\d+)/),
      frame: nums(/frame ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/),
      over: nums(/over (\d+)%/)[0] ?? 0,
      paint: nums(/paint ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/),
      tick: nums(/tick ([\d.]+)\/([\d.]+)\/([\d.]+)\/([\d.]+)/),
      mem: nums(/mem ([\d.]+) MB/)[0] ?? 0,
      drawn: nums(/drawn (\d+)%/)[0] ?? 0,
      whole: nums(/whole (\d+)/)[0] ?? 0,
    };
  });
  // 跳过第 1 秒窗口冷启动建窗样本
  const active = rows.slice(1);
  return {
    scene: names[idx] ?? `bench-${idx + 1}`,
    targetRefreshHz: active[0]?.fps[1] ?? null,
    activeSeconds: active.length,
    avgFrameMs: avg(active.map((r) => r.frame[0])),
    p95FrameMsAvg: avg(active.map((r) => r.frame[2])),
    maxFrameMs: max(active.map((r) => r.frame[3])),
    avgPaintMs: avg(active.map((r) => r.paint[0])),
    maxPaintMs: max(active.map((r) => r.paint[3])),
    avgTickMs: avg(active.map((r) => r.tick[0])),
    avgOverPct: avg(active.map((r) => r.over)),
    peakMemMB: max(active.map((r) => r.mem)),
    avgDrawnPct: avg(active.map((r) => r.drawn)),
    totalWholeRedraws: active.reduce((sum, r) => sum + r.whole, 0),
    ...(showRaw ? { samples: active.map((r) => r.raw) } : {}),
  };
});

console.log(JSON.stringify(summary, null, 2));
