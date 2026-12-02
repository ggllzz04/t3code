import type {
  OrchestrationV2ProviderTurnTokenUsage,
  ProviderDriverKind,
  UsageModelRateEntry,
  UsageProviderKind,
} from "@t3tools/contracts";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import * as DateTime from "effect/DateTime";

import type { TaskListPlan } from "../../session-logic";

const TOOL_ITEM_TYPES = new Set<string>([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "tool_call",
  "mcp_tool_call",
  "dynamic_tool_call",
  "collab_agent_tool_call",
  "image_view",
]);

const FIRST_TOKEN_ITEM_TYPES = new Set<string>(["assistant_message", "reasoning"]);

const DEFAULT_CLAUDE_CACHE_TTL_MS = 5 * 60_000;

export interface SpeedPoint {
  readonly turnIndex: number;
  readonly tokPerSec: number;
  readonly outputTokens: number;
  readonly model: string | null;
}

export interface CompactionStats {
  readonly count: number;
  readonly lastBeforeTokens: number | null;
  readonly lastAfterTokens: number | null;
  readonly totalSavedTokens: number;
}

export interface CacheCountdown {
  readonly expiresAtMs: number;
  readonly remainingMs: number;
  readonly ttlMs: number;
  readonly expired: boolean;
}

export interface PowertoolsSessionMetrics {
  readonly turnCount: number;
  readonly stepCount: number;
  readonly toolCallCount: number;
  readonly runningToolCount: number;
  readonly totalInputTokens: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRate: number | null;
  readonly estimatedCostUsd: number | null;
  readonly cacheSavingsUsd: number;
  readonly speedSeries: readonly SpeedPoint[];
  readonly avgTokPerSec: number | null;
  readonly peakTokPerSec: number | null;
  readonly latestTokPerSec: number | null;
  readonly modelDurationMs: number;
  readonly toolDurationMs: number;
  readonly totalElapsedMs: number;
  readonly activeElapsedMs: number | null;
  readonly latestTtftMs: number | null;
  readonly avgTtftMs: number | null;
  readonly lastStepCachedTokens: number | null;
  readonly lastStepNewInputTokens: number | null;
  readonly compaction: CompactionStats;
  readonly claudeCacheCountdown: CacheCountdown | null;
  readonly models: readonly string[];
  readonly doneTasks: number;
  readonly totalTasks: number;
  readonly taskProgressRatio: number;
}

function toEpochMs(value: DateTime.Utc | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return DateTime.toEpochMillis(value);
}

// 合并并行工具执行区间，避免并发调用重复累加工具耗时。
function mergedIntervalDurationMs(intervals: ReadonlyArray<readonly [number, number]>): number {
  if (intervals.length === 0) return 0;
  const sorted = [...intervals]
    .filter(([start, end]) => end > start)
    .toSorted((a, b) => a[0] - b[0]);
  if (sorted.length === 0) return 0;
  let total = 0;
  let [curStart, curEnd] = sorted[0]!;
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i]!;
    if (start <= curEnd) {
      if (end > curEnd) curEnd = end;
    } else {
      total += curEnd - curStart;
      curStart = start;
      curEnd = end;
    }
  }
  return total + (curEnd - curStart);
}

/** 将 ProviderDriverKind 映射到计费查询使用的 UsageProviderKind。 */
export function driverToUsageProvider(
  driver: ProviderDriverKind | string | null | undefined,
): UsageProviderKind | undefined {
  switch (driver) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "cursor":
      return "cursor";
    case "opencode":
      return "opencode";
    case "antigravity":
      return "antigravity";
    case "pi":
      return "pi";
    case "muse":
      return "muse";
    case "grok":
      return "grok";
    default:
      return undefined;
  }
}

function itemUpdatedAtMs(item: ThreadStructureTurnItem): number | null {
  return "updatedAt" in item ? toEpochMs(item.updatedAt) : null;
}

function isToolItem(item: ThreadStructureTurnItem): boolean {
  return TOOL_ITEM_TYPES.has(item.type);
}

function resolveTurnItems(projection: ThreadStructure | null): readonly ThreadStructureTurnItem[] {
  if (!projection) return [];
  if (projection.turnItems.length > 0) return projection.turnItems;
  return projection.visibleTurnItems.map((entry) => entry.item);
}

export function derivePowertoolsMetrics(input: {
  readonly projection: ThreadStructure | null;
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly liveTokenUsage: OrchestrationV2ProviderTurnTokenUsage | null;
  readonly taskList: TaskListPlan | null;
  readonly modelRates: Readonly<Record<string, UsageModelRateEntry>>;
  readonly activeModel: string | null;
  readonly providerDriver: ProviderDriverKind | string | null;
  readonly isWorking: boolean;
  readonly activeWorkStartedAt: string | null;
  readonly nowMs: number;
}): PowertoolsSessionMetrics {
  const {
    projection,
    contextWindow,
    liveTokenUsage,
    taskList,
    modelRates,
    activeModel,
    providerDriver,
    isWorking,
    activeWorkStartedAt,
    nowMs,
  } = input;

  const turns = projection?.providerTurns ?? [];
  const items = resolveTurnItems(projection);

  const itemsByTurnId = new Map<string, ThreadStructureTurnItem[]>();
  let toolCallCount = 0;
  let runningToolCount = 0;
  let stepCount = 0;
  const allToolIntervals: Array<readonly [number, number]> = [];
  let compactionCount = 0;
  let lastBeforeTokens: number | null = null;
  let lastAfterTokens: number | null = null;
  let totalSavedTokens = 0;

  for (const item of items) {
    if (item.providerTurnId !== null) {
      const list = itemsByTurnId.get(item.providerTurnId);
      if (list) list.push(item);
      else itemsByTurnId.set(item.providerTurnId, [item]);
    }
    if (isToolItem(item)) {
      toolCallCount += 1;
      stepCount += 1;
      if (item.status === "running" || item.status === "pending") {
        runningToolCount += 1;
      }
      const start = toEpochMs(item.startedAt);
      const end =
        toEpochMs(item.completedAt) ?? (item.status === "running" ? nowMs : itemUpdatedAtMs(item));
      if (start !== null && end !== null && end > start) {
        allToolIntervals.push([start, end]);
      }
    } else if (item.type === "assistant_message") {
      stepCount += 1;
    } else if (item.type === "compaction" && item.status === "completed") {
      compactionCount += 1;
      const before = item.beforeTokenCount ?? null;
      const after = item.afterTokenCount ?? null;
      lastBeforeTokens = before;
      lastAfterTokens = after;
      if (before !== null && after !== null && before > after) {
        totalSavedTokens += before - after;
      }
    }
  }

  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let estimatedCostUsd = 0;
  let hasPricedTurn = false;
  let cacheSavingsUsd = 0;
  let totalTurnDurationMs = 0;
  let totalToolInTurnsMs = 0;
  const speedSeries: SpeedPoint[] = [];
  const ttfts: number[] = [];
  const modelSet = new Set<string>();
  let lastStepCachedTokens: number | null = null;
  let lastStepNewInputTokens: number | null = null;

  if (activeModel?.trim()) {
    modelSet.add(activeModel.trim());
  }

  for (let index = 0; index < turns.length; index += 1) {
    const turn = turns[index]!;
    const turnModel = turn.model?.trim() || activeModel?.trim() || null;
    if (turnModel) modelSet.add(turnModel);

    const turnItems = itemsByTurnId.get(turn.id) ?? [];
    const turnStart = toEpochMs(turn.startedAt);
    const turnEnd = toEpochMs(turn.completedAt) ?? (turn.status === "running" ? nowMs : null);

    // 计算本轮工具耗时并集
    const turnToolIntervals: Array<readonly [number, number]> = [];
    let firstTokenAt: number | null = null;
    for (const item of turnItems) {
      if (isToolItem(item)) {
        const s = toEpochMs(item.startedAt);
        const e =
          toEpochMs(item.completedAt) ??
          (item.status === "running" ? nowMs : itemUpdatedAtMs(item));
        if (s !== null && e !== null && e > s) {
          turnToolIntervals.push([s, e]);
        }
      }
      if (FIRST_TOKEN_ITEM_TYPES.has(item.type)) {
        const s = toEpochMs(item.startedAt) ?? itemUpdatedAtMs(item);
        if (s !== null && (firstTokenAt === null || s < firstTokenAt)) {
          firstTokenAt = s;
        }
      }
    }

    const turnToolMs = mergedIntervalDurationMs(turnToolIntervals);
    const turnDurationMs =
      turnStart !== null && turnEnd !== null && turnEnd > turnStart ? turnEnd - turnStart : 0;
    totalTurnDurationMs += turnDurationMs;
    totalToolInTurnsMs += Math.min(turnDurationMs, turnToolMs);

    if (turnStart !== null && firstTokenAt !== null && firstTokenAt >= turnStart) {
      const ttft = firstTokenAt - turnStart;
      // 过滤超过 10 分钟的异常挂起值
      if (ttft <= 600_000) {
        ttfts.push(ttft);
      }
    }

    const usage = turn.turnTokenUsage;
    const snap = turn.tokenUsage;
    let turnInputTotal = 0;
    let turnCached = 0;
    let turnCacheCreate = 0;
    let turnUncached = 0;
    let turnOutput = 0;
    let turnReasoning = 0;

    if (usage !== undefined && usage.localCommand !== true) {
      turnInputTotal = usage.inputTokens ?? 0;
      turnCached = usage.cachedInputTokens ?? 0;
      turnCacheCreate = usage.cacheCreationTokens ?? 0;
      turnUncached = Math.max(0, turnInputTotal - turnCached - turnCacheCreate);
      turnOutput = usage.outputTokens ?? 0;
      turnReasoning = usage.reasoningTokens ?? 0;
    } else if (snap !== undefined) {
      turnInputTotal = snap.inputTokens ?? 0;
      turnCached = snap.cachedInputTokens ?? 0;
      turnUncached = Math.max(0, turnInputTotal - turnCached);
      turnOutput = snap.outputTokens ?? 0;
      turnReasoning = snap.reasoningOutputTokens ?? 0;
    }

    if (turnInputTotal > 0 || turnOutput > 0) {
      uncachedInputTokens += turnUncached;
      cachedInputTokens += turnCached;
      cacheCreationTokens += turnCacheCreate;
      outputTokens += turnOutput;
      reasoningTokens += turnReasoning;
      lastStepCachedTokens = turnCached;
      lastStepNewInputTokens = turnUncached + turnCacheCreate;

      if (turnModel) {
        const rate = modelRates[turnModel];
        if (rate) {
          hasPricedTurn = true;
          estimatedCostUsd +=
            turnUncached * rate.inputCostPerToken +
            turnCached * rate.cacheReadCostPerToken +
            turnCacheCreate * rate.cacheCreationCostPerToken +
            turnOutput * rate.outputCostPerToken;
          if (rate.inputCostPerToken > rate.cacheReadCostPerToken) {
            cacheSavingsUsd += turnCached * (rate.inputCostPerToken - rate.cacheReadCostPerToken);
          }
        }
      }
    }

    const modelMs = Math.max(0, turnDurationMs - Math.min(turnDurationMs, turnToolMs));
    if (turnOutput > 0 && modelMs >= 250) {
      const tokPerSec = turnOutput / (modelMs / 1000);
      if (Number.isFinite(tokPerSec) && tokPerSec > 0 && tokPerSec < 5000) {
        speedSeries.push({
          turnIndex: index + 1,
          tokPerSec,
          outputTokens: turnOutput,
          model: turnModel,
        });
      }
    }
  }

  // 若单轮 turnTokenUsage 均为空，兜底取上下文快照中的累计统计
  if (
    uncachedInputTokens === 0 &&
    cachedInputTokens === 0 &&
    outputTokens === 0 &&
    contextWindow !== null
  ) {
    const snapIn = contextWindow.inputTokens ?? 0;
    const snapCached = contextWindow.cachedInputTokens ?? 0;
    uncachedInputTokens = Math.max(0, snapIn - snapCached);
    cachedInputTokens = snapCached;
    outputTokens = contextWindow.outputTokens ?? 0;
    reasoningTokens = contextWindow.reasoningOutputTokens ?? 0;
    if (lastStepCachedTokens === null && (snapIn > 0 || snapCached > 0)) {
      lastStepCachedTokens = contextWindow.lastCachedInputTokens ?? snapCached;
      const lastIn = contextWindow.lastInputTokens ?? snapIn;
      lastStepNewInputTokens = Math.max(0, lastIn - (lastStepCachedTokens ?? 0));
    }
    if (!hasPricedTurn && activeModel && modelRates[activeModel]) {
      const rate = modelRates[activeModel]!;
      hasPricedTurn = true;
      estimatedCostUsd =
        uncachedInputTokens * rate.inputCostPerToken +
        cachedInputTokens * rate.cacheReadCostPerToken +
        outputTokens * rate.outputCostPerToken;
    }
  }

  if (!hasPricedTurn && contextWindow?.cost && Number.isFinite(contextWindow.cost.amount)) {
    hasPricedTurn = true;
    estimatedCostUsd = contextWindow.cost.amount;
  }

  if (lastStepCachedTokens === null && liveTokenUsage !== null) {
    const liveIn = liveTokenUsage.inputTokens ?? 0;
    const liveCached = liveTokenUsage.cachedInputTokens ?? 0;
    if (liveIn > 0 || liveCached > 0) {
      lastStepCachedTokens = liveCached;
      lastStepNewInputTokens = Math.max(0, liveIn - liveCached);
    }
  }

  const totalInputTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  const totalTokens = totalInputTokens + outputTokens;
  const cacheHitRate = totalInputTokens > 0 ? (cachedInputTokens / totalInputTokens) * 100 : null;

  const avgTokPerSec =
    speedSeries.length > 0
      ? speedSeries.reduce((sum, point) => sum + point.tokPerSec, 0) / speedSeries.length
      : null;
  const peakTokPerSec =
    speedSeries.length > 0 ? Math.max(...speedSeries.map((point) => point.tokPerSec)) : null;
  const latestTokPerSec = speedSeries.at(-1)?.tokPerSec ?? null;

  const toolDurationMs =
    totalToolInTurnsMs > 0 ? totalToolInTurnsMs : mergedIntervalDurationMs(allToolIntervals);
  const modelDurationMs = Math.max(0, totalTurnDurationMs - toolDurationMs);

  const activeStartMs = toEpochMs(activeWorkStartedAt);
  const activeElapsedMs =
    isWorking && activeStartMs !== null && nowMs >= activeStartMs ? nowMs - activeStartMs : null;
  const totalElapsedMs =
    totalTurnDurationMs > 0
      ? totalTurnDurationMs
      : (activeElapsedMs ?? contextWindow?.durationMs ?? 0);

  const latestTtftMs = ttfts.at(-1) ?? null;
  const avgTtftMs =
    ttfts.length > 0 ? ttfts.reduce((sum, value) => sum + value, 0) / ttfts.length : null;

  // Claude Prompt Cache 过期倒计时（仅 Claude 渠道或显式带 promptCacheExpiresAt 时显示）
  let claudeCacheCountdown: CacheCountdown | null = null;
  const isClaude = providerDriver === "claudeAgent";
  const explicitExpiresAt = toEpochMs(liveTokenUsage?.promptCacheExpiresAt);
  const ttlMs = liveTokenUsage?.promptCacheTtlMs ?? DEFAULT_CLAUDE_CACHE_TTL_MS;
  const updatedAtMs = toEpochMs(liveTokenUsage?.updatedAt ?? contextWindow?.updatedAt);
  if (explicitExpiresAt !== null) {
    const remainingMs = Math.max(0, explicitExpiresAt - nowMs);
    claudeCacheCountdown = {
      expiresAtMs: explicitExpiresAt,
      remainingMs,
      ttlMs,
      expired: remainingMs <= 0,
    };
  } else if (
    isClaude &&
    updatedAtMs !== null &&
    (cachedInputTokens > 0 || (contextWindow?.usedTokens ?? 0) > 0)
  ) {
    const expiresAtMs = updatedAtMs + ttlMs;
    const remainingMs = Math.max(0, expiresAtMs - nowMs);
    claudeCacheCountdown = {
      expiresAtMs,
      remainingMs,
      ttlMs,
      expired: remainingMs <= 0,
    };
  }

  const totalTasks = taskList?.steps.length ?? 0;
  const doneTasks = taskList?.steps.filter((step) => step.status === "completed").length ?? 0;
  const taskProgressRatio =
    totalTasks > 0 ? doneTasks / totalTasks : isWorking ? 0 : totalTokens > 0 ? 1 : 0;

  return {
    turnCount: turns.length,
    stepCount,
    toolCallCount,
    runningToolCount,
    totalInputTokens,
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    cacheHitRate,
    estimatedCostUsd: hasPricedTurn ? estimatedCostUsd : null,
    cacheSavingsUsd,
    speedSeries,
    avgTokPerSec,
    peakTokPerSec,
    latestTokPerSec,
    modelDurationMs,
    toolDurationMs,
    totalElapsedMs,
    activeElapsedMs,
    latestTtftMs,
    avgTtftMs,
    lastStepCachedTokens,
    lastStepNewInputTokens,
    compaction: {
      count: compactionCount,
      lastBeforeTokens,
      lastAfterTokens,
      totalSavedTokens,
    },
    claudeCacheCountdown,
    models: [...modelSet],
    doneTasks,
    totalTasks,
    taskProgressRatio,
  };
}

/** 格式化紧凑 Token 数量（例如 1.2K / 128.4K / 1.5M）。 */
export function formatCompactTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "0";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}K`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(2)}K`;
  return String(Math.round(tokens));
}

/** 格式化毫秒耗时（例如 420ms / 3.4s / 2m 15s）。 */
export function formatCompactDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "--";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${totalSeconds.toFixed(1)}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  const remMins = minutes % 60;
  return `${hours}h ${remMins}m`;
}

/** 格式化美元参考费用。 */
export function formatEstimatedCost(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd)) return "--";
  if (usd <= 0) return "$0.00";
  if (usd < 0.001) return `<$0.001`;
  if (usd < 0.1) return `$${usd.toFixed(4)}`;
  if (usd < 10) return `$${usd.toFixed(3)}`;
  return `$${usd.toFixed(2)}`;
}
