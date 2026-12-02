import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { ArchiveIcon, CpuIcon, FlameIcon } from "lucide-react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  formatCompactDuration,
  formatCompactTokens,
  type PowertoolsSessionMetrics,
} from "./deriveSessionMetrics";
import { usePowertoolsCopy } from "./powertoolsCopy";

export function ContextWindowCard({
  contextWindow,
  metrics,
}: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly metrics: PowertoolsSessionMetrics;
}) {
  const copy = usePowertoolsCopy();
  const maxTokens =
    contextWindow?.maxTokens != null && contextWindow.maxTokens > 0
      ? contextWindow.maxTokens
      : null;
  const usedTokens = contextWindow?.usedTokens ?? 0;
  const usedPercent =
    maxTokens !== null &&
    contextWindow?.usedPercentage !== null &&
    contextWindow?.usedPercentage !== undefined
      ? Math.round(Math.max(0, Math.min(100, contextWindow.usedPercentage)))
      : maxTokens !== null
        ? Math.round(Math.min(100, (usedTokens / maxTokens) * 100))
        : null;
  const threshold = contextWindow?.autoCompactThreshold ?? null;
  const thresholdPercent =
    maxTokens !== null && threshold !== null && threshold > 0 && threshold < maxTokens
      ? (threshold / maxTokens) * 100
      : null;

  const cachedStep = metrics.lastStepCachedTokens ?? 0;
  const newStep = metrics.lastStepNewInputTokens ?? 0;
  const stepInputTotal = cachedStep + newStep;
  const cachedShare = stepInputTotal > 0 ? Math.round((cachedStep / stepInputTotal) * 100) : null;

  const countdown = metrics.claudeCacheCountdown;
  const countdownWarn = countdown !== null && !countdown.expired && countdown.remainingMs <= 60_000;

  return (
    <div className="rounded-xl border border-border/60 bg-background/45 p-2.5 text-xs">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-2xs font-medium text-muted-foreground">
          <CpuIcon className="size-3" aria-hidden />
          {copy.contextWindow}
        </span>
        <span
          className={cn(
            "text-2xs font-semibold tabular-nums",
            usedPercent !== null && usedPercent >= 90
              ? "text-error-foreground"
              : usedPercent !== null && usedPercent >= 80
                ? "text-warning-foreground"
                : "text-foreground",
          )}
        >
          {usedPercent !== null ? `${usedPercent}%` : formatContextWindowTokens(usedTokens)}
        </span>
      </div>

      <div className="relative h-2 w-full rounded-full bg-muted-foreground/20">
        {usedPercent !== null && usedPercent > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              usedPercent >= 90 ? "bg-error" : usedPercent >= 80 ? "bg-warning" : "bg-primary",
            )}
            style={{ width: `max(${usedPercent}%, 6px)` }}
          />
        ) : null}
        {thresholdPercent !== null ? (
          <SharedTooltipTrigger
            render={
              <span
                aria-hidden
                className="absolute -top-0.5 h-3 w-0.5 -translate-x-1/2 rounded-full bg-foreground/75"
                style={{ left: `clamp(2px, ${thresholdPercent}%, calc(100% - 2px))` }}
              />
            }
            label={copy.autoCompactAt(formatContextWindowTokens(threshold ?? 0))}
          />
        ) : null}
      </div>

      <div className="mt-1 flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
        <span>
          {contextWindow
            ? maxTokens !== null
              ? `${formatContextWindowTokens(usedTokens)} / ${formatContextWindowTokens(maxTokens)}`
              : copy.tokensOnly(formatContextWindowTokens(usedTokens))
            : copy.noContextTelemetry}
        </span>
        {threshold !== null && threshold > 0 ? (
          <span>{copy.compactAt(formatContextWindowTokens(threshold))}</span>
        ) : null}
      </div>

      {stepInputTotal > 0 ? (
        <div className="mt-2 space-y-1 border-t border-border/50 pt-1.5">
          <div className="flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
            <span>{copy.cachedStep(formatCompactTokens(cachedStep))}</span>
            <span>{copy.newStep(formatCompactTokens(newStep))}</span>
          </div>
          <div className="flex h-1.5 overflow-hidden rounded-full bg-muted-foreground/15">
            <span className="h-full bg-success" style={{ width: `${cachedShare ?? 0}%` }} />
            <span
              className="h-full bg-primary/75"
              style={{ width: `${100 - (cachedShare ?? 0)}%` }}
            />
          </div>
        </div>
      ) : null}

      {metrics.compaction.count > 0 || countdown !== null ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/50 pt-1.5 text-3xs tabular-nums">
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <ArchiveIcon className="size-3 shrink-0" aria-hidden />
            <span>
              {metrics.compaction.count > 0
                ? metrics.compaction.totalSavedTokens > 0
                  ? copy.compactedWithSaved(
                      metrics.compaction.count,
                      formatCompactTokens(metrics.compaction.totalSavedTokens),
                    )
                  : copy.compactedCount(metrics.compaction.count)
                : copy.noCompactions}
            </span>
          </span>

          {countdown !== null ? (
            <SharedTooltipTrigger
              render={
                <span
                  className={cn(
                    "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium",
                    countdown.expired
                      ? "bg-muted text-muted-foreground"
                      : countdownWarn
                        ? "bg-warning/15 text-warning-foreground"
                        : "bg-success/15 text-success-foreground",
                  )}
                />
              }
              label={copy.claudeCacheTooltip}
            >
              <FlameIcon className="size-2.5 shrink-0" aria-hidden />
              {countdown.expired
                ? copy.cacheExpired
                : copy.cacheRemaining(formatCompactDuration(countdown.remainingMs))}
            </SharedTooltipTrigger>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
