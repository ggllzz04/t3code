import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  paceRemainingPercent,
  remainingPercent,
  type LimitPoolWindow,
} from "@t3tools/shared/usageLimits";
import { formatDuration, limitsNotice } from "@t3tools/shared/usageLimitsCopy";
import { Link } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import { ExternalLinkIcon, GaugeIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  nextPoolReset,
  resolveThreadDetailsLimits,
  resolveThreadHttpQuotas,
} from "../chat/ThreadDetailsUsage.logic";
import { usePowertoolsCopy } from "./powertoolsCopy";

function toneForRemaining(left: number): "error" | "warning" | "ok" {
  if (left <= 10) return "error";
  if (left <= 25) return "warning";
  return "ok";
}

function QuotaBarRow({
  label,
  left,
  tick,
  resetText,
}: {
  readonly label: string;
  readonly left: number;
  readonly tick: number | null;
  readonly resetText: string | null;
}) {
  const tone = toneForRemaining(left);
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between gap-2 text-2xs tabular-nums">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {resetText ? (
            <span className="text-3xs text-muted-foreground/75">{resetText}</span>
          ) : null}
          <span
            className={cn(
              "font-semibold",
              tone === "error"
                ? "text-error-foreground"
                : tone === "warning"
                  ? "text-warning-foreground"
                  : "text-foreground",
            )}
          >
            {left}%
          </span>
        </span>
      </div>
      <div className="relative h-1.5 w-full rounded-full bg-muted-foreground/20">
        {left > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 left-0 rounded-full",
              tone === "error"
                ? "bg-error"
                : tone === "warning"
                  ? "bg-warning"
                  : "bg-foreground/80",
            )}
            style={{ width: `max(${left}%, 6px)` }}
          />
        ) : null}
        {tick !== null ? (
          <span
            aria-hidden
            className="absolute -top-0.5 h-2.5 w-px -translate-x-1/2 bg-foreground/75"
            style={{ left: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
          />
        ) : null}
      </div>
    </div>
  );
}

function WindowQuotaRow({
  window,
  now,
}: {
  readonly window: ServerProviderUsageWindow;
  readonly now: number;
}) {
  const copy = usePowertoolsCopy();
  const m = useMessages();
  const left = remainingPercent(window);
  const tick = paceRemainingPercent(window, now);
  const resetsAt = window.resetsAt ? Date.parse(window.resetsAt) : Number.NaN;
  const resetText =
    Number.isFinite(resetsAt) && resetsAt > now
      ? copy.resetsIn(formatDuration(resetsAt - now, m))
      : null;
  return <QuotaBarRow label={window.label} left={left} tick={tick} resetText={resetText} />;
}

function PoolQuotaRow({ window, now }: { readonly window: LimitPoolWindow; readonly now: number }) {
  const copy = usePowertoolsCopy();
  const m = useMessages();
  const next = nextPoolReset(window, now);
  const resetText = next ? copy.resetsIn(formatDuration(next.at - now, m)) : null;
  return (
    <QuotaBarRow
      label={window.label}
      left={window.remainingPercent}
      tick={window.paceRemainingPercent}
      resetText={resetText}
    />
  );
}

const QUOTA_ALL_STORAGE_KEY = "t3code:powertools:quota-all";

function readQuotaAllStorage(): boolean {
  try {
    return window.localStorage.getItem(QUOTA_ALL_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function AccountQuotaCard({
  environmentId,
  providerInstanceId,
  model,
  providers,
  sources,
}: {
  readonly environmentId: EnvironmentId;
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly model: string | null;
  readonly providers: readonly ServerProvider[];
  readonly sources: UsageLimitSourceSnapshots;
}) {
  const copy = usePowertoolsCopy();
  const m = useMessages();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const [showAllProviders, setShowAllProviders] = useState(readQuotaAllStorage);
  const [refreshing, setRefreshing] = useState(false);
  const refreshProvidersCommand = useAtomCommand(serverEnvironment.refreshProviders);

  const activeProvider = providers.find((entry) => entry.instanceId === providerInstanceId) ?? null;
  const resolved = resolveThreadDetailsLimits(providerInstanceId, model, providers, sources, now);
  const httpQuotas = resolveThreadHttpQuotas(providerInstanceId, sources);
  const otherProvidersWithLimits = providers.filter(
    (provider) =>
      provider.enabled &&
      provider.instanceId !== providerInstanceId &&
      provider.usageLimits !== undefined &&
      provider.usageLimits.windows.length > 0,
  );

  const toggleShowAll = () => {
    setShowAllProviders((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(QUOTA_ALL_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // 忽略受限存储环境异常
      }
      return next;
    });
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    await refreshProvidersCommand({
      environmentId,
      input: {
        limitsOnly: true,
        ...(providerInstanceId !== null && !showAllProviders
          ? { instanceId: providerInstanceId }
          : {}),
      },
    });
    setRefreshing(false);
  };

  const activeNotice = resolved?.kind === "instance" ? limitsNotice(resolved.limits, m) : null;
  const hasActiveWindows =
    (resolved?.kind === "pool" && resolved.windows.length > 0) ||
    (resolved?.kind === "instance" &&
      resolved.limits.windows.length > 0 &&
      activeNotice === null) ||
    httpQuotas.length > 0;
  const activeProviderName = activeProvider?.displayName ?? activeProvider?.driver ?? null;
  const allQuotaCount = otherProvidersWithLimits.length + (hasActiveWindows ? 1 : 0);
  const hideEmptyActiveInAllMode =
    showAllProviders && !hasActiveWindows && otherProvidersWithLimits.length > 0;

  return (
    <div className="rounded-xl border border-border/60 bg-background/45 p-2.5 text-xs">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium text-muted-foreground">
          <GaugeIcon className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{copy.accountQuota}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {otherProvidersWithLimits.length > 0 ? (
            <button
              type="button"
              onClick={toggleShowAll}
              className="rounded px-1.5 py-0.5 text-3xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {showAllProviders ? copy.currentOnly : copy.allProviders(allQuotaCount)}
            </button>
          ) : null}
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                onClick={() => {
                  void handleRefresh();
                }}
                disabled={refreshing}
                aria-label={copy.refreshQuota}
                className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
              />
            }
            label={copy.refreshQuota}
          >
            <RefreshCwIcon className={cn("size-3", refreshing && "animate-spin")} aria-hidden />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            render={
              <Link
                to="/usage"
                aria-label={copy.openUsagePage}
                className="inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
              />
            }
            label={copy.openUsagePage}
          >
            <ExternalLinkIcon className="size-3" aria-hidden />
          </SharedTooltipTrigger>
        </div>
      </div>

      <div className="space-y-2">
        {hasActiveWindows ? (
          <div className="space-y-1.5">
            {activeProviderName ? (
              <div className="text-3xs font-medium text-muted-foreground">{activeProviderName}</div>
            ) : null}
            {resolved?.kind === "pool"
              ? resolved.windows.map((window) => (
                  <PoolQuotaRow key={window.id} window={window} now={now} />
                ))
              : resolved?.kind === "instance" &&
                  activeNotice === null &&
                  resolved.limits.windows.length > 0
                ? resolved.limits.windows.map((window) => (
                    <WindowQuotaRow key={window.id} window={window} now={now} />
                  ))
                : null}

            {httpQuotas.map(({ key, accountLabel, window }) => (
              <WindowQuotaRow
                key={key}
                window={{
                  ...window,
                  label: accountLabel ? `${accountLabel} · ${window.label}` : window.label,
                }}
                now={now}
              />
            ))}
          </div>
        ) : null}

        {!hasActiveWindows && !hideEmptyActiveInAllMode ? (
          <div className="rounded-lg bg-muted/30 px-2 py-1.5 text-2xs text-muted-foreground">
            {activeProviderName ? (
              <div className="mb-0.5 text-3xs font-medium text-foreground/75">
                {activeProviderName}
              </div>
            ) : null}
            <div>
              {activeNotice
                ? activeNotice
                : activeProvider?.driver === "antigravity"
                  ? copy.antigravityReadingHint
                  : copy.noQuotaWindows}
            </div>
          </div>
        ) : null}

        {showAllProviders && otherProvidersWithLimits.length > 0 ? (
          <div className={cn("space-y-2", hasActiveWindows && "border-t border-border/50 pt-2")}>
            {otherProvidersWithLimits.map((provider) => (
              <div key={provider.instanceId} className="space-y-1.5">
                <div className="text-3xs font-medium text-muted-foreground">
                  {provider.displayName ?? provider.driver}
                </div>
                {provider.usageLimits?.windows.map((window) => (
                  <WindowQuotaRow
                    key={`${provider.instanceId}:${window.id}`}
                    window={window}
                    now={now}
                  />
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
