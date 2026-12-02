import type {
  EnvironmentId,
  OrchestrationV2ProviderTurnTokenUsage,
  ProviderDriverKind,
  UsageModelRateEntry,
} from "@t3tools/contracts";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { ChevronDownIcon, OrbitIcon, PinIcon, PinOffIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import type { ThreadDetailsUsageInput } from "../chat/ThreadDetailsUsage";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AccountQuotaCard } from "./AccountQuotaCard";
import { ContextWindowCard } from "./ContextWindowCard";
import { derivePowertoolsMetrics, driverToUsageProvider } from "./deriveSessionMetrics";
import { usePowertoolsCopy } from "./powertoolsCopy";
import { SessionStatsCard } from "./SessionStatsCard";
import { TaskOverviewCard } from "./TaskOverviewCard";

const PINNED_STORAGE_KEY = "t3.powertools.pinned.v1";
const COLLAPSED_STORAGE_KEY = "t3.powertools.collapsed.v1";
const EMPTY_RATES: Readonly<Record<string, UsageModelRateEntry>> = {};

function readStoredFlag(key: string, fallback: boolean): boolean {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // 隐私模式或受限环境跳过本地存储读取。
  }
  return fallback;
}

function writeStoredFlag(key: string, value: boolean): void {
  try {
    window.localStorage.setItem(key, value ? "true" : "false");
  } catch {
    // 忽略存储写入错误。
  }
}

export interface ThreadDetailsPowertoolsInput {
  readonly projection: ThreadStructure | null;
  readonly liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly providerDriver: ProviderDriverKind | null;
  readonly isWorking: boolean;
  readonly activeWorkStartedAt: string | null;
}

export function ThreadDetailsPowertools({
  environmentId,
  usage,
  taskList,
  powertools,
  pinned,
  onPinnedChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly usage: ThreadDetailsUsageInput;
  readonly taskList: TaskListPlan | null;
  readonly powertools: ThreadDetailsPowertoolsInput;
  readonly pinned: boolean;
  readonly onPinnedChange: (next: boolean) => void;
}) {
  const copy = usePowertoolsCopy();
  const [collapsed, setCollapsed] = useState(() => readStoredFlag(COLLAPSED_STORAGE_KEY, false));
  const [nowMs, setNowMs] = useState(() => Date.now());

  const candidateModels = collectCandidateModels(powertools.projection, usage.model);
  const usageProvider = driverToUsageProvider(powertools.providerDriver);
  const ratesQuery = useEnvironmentQuery(
    candidateModels.length > 0
      ? serverEnvironment.usageModelRates({
          environmentId,
          input: {
            models: candidateModels,
            ...(usageProvider !== undefined ? { provider: usageProvider } : {}),
          },
        })
      : null,
  );
  const modelRates = ratesQuery.data?.rates ?? EMPTY_RATES;

  const metrics = derivePowertoolsMetrics({
    projection: powertools.projection,
    contextWindow: usage.contextWindow,
    liveTokenUsage: powertools.liveTokenUsage,
    taskList,
    modelRates,
    activeModel: usage.model,
    providerDriver: powertools.providerDriver,
    isWorking: powertools.isWorking,
    activeWorkStartedAt: powertools.activeWorkStartedAt,
    nowMs,
  });

  const needsLiveTick =
    !collapsed &&
    (powertools.isWorking ||
      (metrics.claudeCacheCountdown !== null && !metrics.claudeCacheCountdown.expired));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 仅在任务运行或 Claude 缓存倒计时有效时每秒刷新读数，空闲时立即销毁定时器
  useEffect(() => {
    if (!needsLiveTick) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [needsLiveTick]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    writeStoredFlag(COLLAPSED_STORAGE_KEY, next);
  };

  const togglePinned = () => {
    const next = !pinned;
    writeStoredFlag(PINNED_STORAGE_KEY, next);
    onPinnedChange(next);
  };

  const pinLabel = pinned ? copy.unpinPanel : copy.pinPanel;

  return (
    <section
      aria-label={copy.powertoolsAria}
      data-powertools-panel
      className="border-b border-border/65 px-2 pt-2 pb-2.5"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          className="inline-flex min-w-0 items-center gap-1.5 text-2xs font-semibold tracking-tight text-foreground/90 hover:text-foreground"
        >
          <OrbitIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="truncate">{copy.powertoolsTitle}</span>
          <ChevronDownIcon
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform",
              collapsed && "-rotate-90",
            )}
            aria-hidden
          />
        </button>

        <div className="flex shrink-0 items-center gap-1">
          <SharedTooltipTrigger
            render={
              <button
                type="button"
                onClick={togglePinned}
                aria-label={pinLabel}
                aria-pressed={pinned}
                className={cn(
                  "inline-flex size-6 items-center justify-center rounded-md transition-colors",
                  pinned
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              />
            }
            label={pinLabel}
          >
            {pinned ? (
              <PinIcon className="size-3" aria-hidden />
            ) : (
              <PinOffIcon className="size-3" aria-hidden />
            )}
          </SharedTooltipTrigger>
        </div>
      </div>

      {!collapsed ? (
        <div className="flex flex-col gap-2">
          <TaskOverviewCard plan={taskList} metrics={metrics} isWorking={powertools.isWorking} />
          <SessionStatsCard metrics={metrics} />
          <ContextWindowCard contextWindow={usage.contextWindow} metrics={metrics} />
          <AccountQuotaCard
            environmentId={environmentId}
            providerInstanceId={usage.providerInstanceId}
            model={usage.model}
            providers={usage.providers}
            sources={usage.sources}
          />
        </div>
      ) : null}
    </section>
  );
}

function collectCandidateModels(
  projection: ThreadStructure | null,
  activeModel: string | null,
): string[] {
  const models = new Set<string>();
  if (activeModel?.trim()) models.add(activeModel.trim());
  for (const turn of projection?.providerTurns ?? []) {
    if (turn.model?.trim()) models.add(turn.model.trim());
  }
  return [...models].toSorted();
}

export function readInitialPowertoolsPinned(): boolean {
  return readStoredFlag(PINNED_STORAGE_KEY, false);
}
