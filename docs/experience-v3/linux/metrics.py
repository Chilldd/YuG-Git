"""Summarize Linux NSH debug logs, or replay the published samples."""
import csv
import gzip
import re
import statistics
import sys
from pathlib import Path

root = Path(sys.argv[1])
# 单独复查 bench-3 时保留独立样本，避免和三场景的基准混算。
isolated = "--isolated" in sys.argv[2:]
prefix = "scene" if isolated else "fps"
scenes = [3] if isolated else [1, 2, 3]
csv_path = root if root.is_file() else root / "samples.csv"
if (root / f"{prefix}1").exists():
    pattern = re.compile(
        r"info nsh::fps fps \d+/(\d+) frame ([\d.]+)/[\d.]+/([\d.]+)/.*? over (\d+)% .*? rss ([\d.]+) MB"
    )
    with csv_path.open("w", newline="") as out:
        writer = csv.writer(out, lineterminator="\n")
        writer.writerow(["run", "scenario", "second", "hz", "mean_ms", "p95_ms", "over_pct", "rss_mb"])
        for run in range(1, 4):
            data = (root / f"{prefix}{run}").read_text()
            assert ("1 test: 1 passed" if isolated else "3 tests: 3 passed") in data
            chunks = data.split("info platform_linux::dev loading build 1")[1:]
            assert len(chunks) == len(scenes)
            for scene, chunk in zip(scenes, chunks):
                matches = pattern.findall(chunk)
                assert len(matches) > 1
                for second, sample in enumerate(matches, 1):
                    writer.writerow([run, scene, second, *sample])

with csv_path.open() as stream:
    samples = list(csv.DictReader(stream))
if samples and "variant" in samples[0]:
    keys = ["mean_ms", "p95_ms", "over_pct", "layout", "paint", "js", "commits", "cpu"]
    print("variant run seconds", *keys, "peak_rss_mb")
    for variant in ("A", "B"):
        rows = [s for s in samples if s["variant"] == variant and int(s["second"]) > 1 and int(s["hz"]) > 0]
        for run in ("1", "2", "3", "4", "all"):
            active = [s for s in rows if run == "all" or s["run"] == run]
            averages = [round(statistics.mean(float(s[key]) for s in active), 2) for key in keys]
            print(variant, run, len(active), *averages, max(float(s["rss_mb"]) for s in active))
    sys.exit(0)

for scene in map(str, scenes):
    active = [s for s in samples if s["scenario"] == scene and int(s["second"]) > 1 and int(s["hz"]) > 0]
    assert {s["run"] for s in active} == {"1", "2", "3"}
    averages = [round(statistics.mean(float(s[key]) for s in active), 2) for key in ("mean_ms", "p95_ms", "over_pct")]
    print("scene", scene, "seconds", len(active), "mean/p95/over", *averages, "peak RSS", max(float(s["rss_mb"]) for s in active))

if isolated or root.is_file():
    sys.exit(0)

if (root / "damage").exists():
    lines = (root / "damage").read_text().splitlines()
else:
    with gzip.open(root / "damage.txt.gz", "rt") as stream:
        lines = stream.readlines()
rects = [map(int, line.split()) for line in lines]
area = [w * h / 10240 for _, x, y, w, h in rects if x >= 0 and y >= 0 and x + w <= 1280 and y + h <= 800]
print("XDamage rectangles", len(area), "mean %", round(statistics.mean(area), 2),
      "median %", round(statistics.median(area), 2), "full %", round(statistics.mean(x == 100 for x in area) * 100, 2))
