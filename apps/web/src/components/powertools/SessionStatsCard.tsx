import {
  ActivityIcon,
  CoinsIcon,
  DatabaseIcon,
  GaugeIcon,
  LayersIcon,
  TimerIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import {
  formatCompactDuration,
  formatCompactTokens,
  formatEstimatedCost,
  type PowertoolsSessionMetrics,
  type SpeedPoint,
} from "./deriveSessionMetrics";
import { usePowertoolsCopy } from "./powertoolsCopy";

function SpeedSparkline({ series }: { readonly series: readonly SpeedPoint[] }) {
  const copy = usePowertoolsCopy();
  if (series.length === 0) {
    return (
      <div className="flex h-11 items-center justify-center rounded-lg bg-muted/35 text-3xs text-muted-foreground/70">
        {copy.noSpeedSamples}
      </div>
    );
  }

  const width = 220;
  const height = 44;
  const padX = 6;
  const padY = 6;
  const values = series.map((item) => item.tokPerSec);
  const maxVal = Math.max(...values, 1);
  const minVal = Math.min(...values, 0);
  const span = Math.max(maxVal - minVal, 1);

  const coords = series.map((item, idx) => {
    const x =
      series.length === 1 ? width / 2 : padX + (idx / (series.length - 1)) * (width - padX * 2);
    const y = padY + (1 - (item.tokPerSec - minVal) / span) * (height - padY * 2);
    return { x, y, item };
  });

  const polylinePoints = coords.map((pt) => `${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ");
  const first = coords[0]!;
  const last = coords.at(-1)!;
  const areaPath =
    coords.length > 1
      ? `M ${first.x.toFixed(1)} ${height} L ${coords
          .map((pt) => `${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`)
          .join(" L ")} L ${last.x.toFixed(1)} ${height} Z`
      : null;

  return (
    <div className="rounded-lg bg-muted/30 px-1.5 py-1">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-11 w-full overflow-visible"
        role="img"
        aria-label={copy.speedChartAria}
      >
        <defs>
          <linearGradient id="powertools-speed-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="currentColor" stopOpacity="0.28" />
            <stop offset="100%" stopColor="currentColor" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {areaPath ? (
          <path d={areaPath} fill="url(#powertools-speed-fill)" className="text-primary" />
        ) : null}
        {coords.length > 1 ? (
          <polyline
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={polylinePoints}
            className="text-primary"
          />
        ) : null}
        {coords.map(({ x, y, item }) => (
          <circle
            key={item.turnIndex}
            cx={x}
            cy={y}
            r={item.turnIndex === last.item.turnIndex ? 2.6 : 1.7}
            className={cn(
              item.turnIndex === last.item.turnIndex ? "fill-primary" : "fill-primary/65",
            )}
          />
        ))}
      </svg>
    </div>
  );
}

function formatRate(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "--";
  return value.toFixed(1);
}

export function SessionStatsCard({ metrics }: { readonly metrics: PowertoolsSessionMetrics }) {
  const copy = usePowertoolsCopy();
  const cacheRateText =
    metrics.cacheHitRate !== null ? `${Math.round(metrics.cacheHitRate)}%` : "--";

  return (
    <div className="rounded-xl border border-border/60 bg-background/45 p-2.5 text-xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
          <ActivityIcon className="size-3" aria-hidden />
          {copy.sessionStats}
        </span>
        <span className="text-3xs text-muted-foreground tabular-nums">
          {copy.turnsAndSteps(metrics.turnCount, metrics.stepCount)}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-1.5">
        <div className="rounded-lg bg-muted/35 px-2 py-1.5">
          <div className="flex items-center gap-1 text-3xs text-muted-foreground">
            <LayersIcon className="size-2.5" aria-hidden />
            {copy.totalTokens}
          </div>
          <div className="mt-0.5 text-xs font-semibold text-foreground tabular-nums">
            {formatCompactTokens(metrics.totalTokens)}
          </div>
          <div className="text-3xs text-muted-foreground/80 tabular-nums">
            {copy.inOutTokens(
              formatCompactTokens(metrics.totalInputTokens),
              formatCompactTokens(metrics.outputTokens),
            )}
          </div>
        </div>

        <div className="rounded-lg bg-muted/35 px-2 py-1.5">
          <div className="flex items-center gap-1 text-3xs text-muted-foreground">
            <CoinsIcon className="size-2.5" aria-hidden />
            {copy.apiRefCost}
          </div>
          <div className="mt-0.5 text-xs font-semibold text-foreground tabular-nums">
            {formatEstimatedCost(metrics.estimatedCostUsd)}
          </div>
          <div className="text-3xs text-muted-foreground/80 tabular-nums">
            {metrics.cacheSavingsUsd > 0.0005
              ? copy.savedCost(formatEstimatedCost(metrics.cacheSavingsUsd))
              : copy.modelRateTable}
          </div>
        </div>

        <div className="rounded-lg bg-muted/35 px-2 py-1.5">
          <div className="flex items-center gap-1 text-3xs text-muted-foreground">
            <DatabaseIcon className="size-2.5" aria-hidden />
            {copy.cacheHit}
          </div>
          <div className="mt-0.5 flex items-baseline justify-between">
            <span className="text-xs font-semibold text-foreground tabular-nums">
              {cacheRateText}
            </span>
            <span className="text-3xs text-muted-foreground/80 tabular-nums">
              {formatCompactTokens(metrics.cachedInputTokens)}
            </span>
          </div>
          <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted-foreground/20">
            <div
              className="h-full rounded-full bg-success"
              style={{ width: `${Math.min(100, Math.max(0, metrics.cacheHitRate ?? 0))}%` }}
            />
          </div>
        </div>

        <div className="rounded-lg bg-muted/35 px-2 py-1.5">
          <div className="flex items-center gap-1 text-3xs text-muted-foreground">
            <TimerIcon className="size-2.5" aria-hidden />
            {copy.ttft}
          </div>
          <div className="mt-0.5 text-xs font-semibold text-foreground tabular-nums">
            {formatCompactDuration(metrics.latestTtftMs)}
          </div>
          <div className="text-3xs text-muted-foreground/80 tabular-nums">
            {copy.avgPrefix(formatCompactDuration(metrics.avgTtftMs))}
          </div>
        </div>
      </div>

      <div className="mt-2 space-y-1">
        <div className="flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
          <span className="inline-flex items-center gap-1">
            <GaugeIcon className="size-2.5" aria-hidden />
            {copy.speedLabel}
          </span>
          <span>
            {copy.avgWord}{" "}
            <strong className="font-medium text-foreground">
              {formatRate(metrics.avgTokPerSec)}
            </strong>
            {" · "}
            {copy.peakWord}{" "}
            <strong className="font-medium text-foreground">
              {formatRate(metrics.peakTokPerSec)}
            </strong>
            {" · "}
            {copy.lastWord}{" "}
            <strong className="font-medium text-primary">
              {formatRate(metrics.latestTokPerSec)}
            </strong>
          </span>
        </div>
        <SpeedSparkline series={metrics.speedSeries} />
      </div>

      <div className="mt-2 flex items-center justify-between border-t border-border/50 pt-1.5 text-2xs text-muted-foreground tabular-nums">
        <span>
          {copy.modelTime}{" "}
          <strong className="font-medium text-foreground">
            {formatCompactDuration(metrics.modelDurationMs)}
          </strong>
        </span>
        <span>
          {copy.toolTime}{" "}
          <strong className="font-medium text-foreground">
            {formatCompactDuration(metrics.toolDurationMs)}
          </strong>
        </span>
      </div>
    </div>
  );
}
