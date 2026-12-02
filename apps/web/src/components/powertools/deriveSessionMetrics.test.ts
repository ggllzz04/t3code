import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";

import {
  derivePowertoolsMetrics,
  formatCompactDuration,
  formatCompactTokens,
  formatEstimatedCost,
} from "./deriveSessionMetrics";

const utc = (iso: string) => DateTime.makeUnsafe(iso);

describe("derivePowertoolsMetrics", () => {
  it("聚合轮次 Token、合并并行工具用时、计算 TTFT、速度序列与参考费用", () => {
    const projection = {
      providerTurns: [
        {
          id: "turn-1",
          providerThreadId: "pt-1",
          nodeId: "node-1",
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "completed",
          startedAt: utc("2026-12-02T10:00:00.000Z"),
          completedAt: utc("2026-12-02T10:00:10.000Z"),
          model: "claude-sonnet-4-5",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 10_000,
            cachedInputTokens: 8_000,
            cacheCreationTokens: 500,
            outputTokens: 600,
            reasoningTokens: 100,
            hasSubagents: false,
          },
        },
        {
          id: "turn-2",
          providerThreadId: "pt-1",
          nodeId: "node-1",
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 2,
          status: "completed",
          startedAt: utc("2026-12-02T10:01:00.000Z"),
          completedAt: utc("2026-12-02T10:01:06.000Z"),
          model: "claude-sonnet-4-5",
          turnTokenUsage: {
            usageScope: "main_agent",
            usageStatus: "complete",
            inputTokens: 12_000,
            cachedInputTokens: 10_000,
            cacheCreationTokens: 0,
            outputTokens: 480,
            reasoningTokens: 0,
            hasSubagents: false,
          },
        },
      ],
      turnItems: [
        // 第 1 轮：首包 1.2s，并行两个工具覆盖 [2s, 6s]（并集 4s）
        {
          id: "item-1",
          type: "reasoning",
          providerTurnId: "turn-1",
          status: "completed",
          startedAt: utc("2026-12-02T10:00:01.200Z"),
          completedAt: utc("2026-12-02T10:00:02.000Z"),
          updatedAt: utc("2026-12-02T10:00:02.000Z"),
        },
        {
          id: "item-2",
          type: "command_execution",
          providerTurnId: "turn-1",
          status: "completed",
          startedAt: utc("2026-12-02T10:00:02.000Z"),
          completedAt: utc("2026-12-02T10:00:05.000Z"),
          updatedAt: utc("2026-12-02T10:00:05.000Z"),
        },
        {
          id: "item-3",
          type: "file_search",
          providerTurnId: "turn-1",
          status: "completed",
          startedAt: utc("2026-12-02T10:00:03.000Z"),
          completedAt: utc("2026-12-02T10:00:06.000Z"),
          updatedAt: utc("2026-12-02T10:00:06.000Z"),
        },
        {
          id: "item-4",
          type: "assistant_message",
          providerTurnId: "turn-1",
          status: "completed",
          startedAt: utc("2026-12-02T10:00:06.000Z"),
          completedAt: utc("2026-12-02T10:00:10.000Z"),
          updatedAt: utc("2026-12-02T10:00:10.000Z"),
        },
        // 第 2 轮：首包 0.8s，无工具调用
        {
          id: "item-5",
          type: "assistant_message",
          providerTurnId: "turn-2",
          status: "completed",
          startedAt: utc("2026-12-02T10:01:00.800Z"),
          completedAt: utc("2026-12-02T10:01:06.000Z"),
          updatedAt: utc("2026-12-02T10:01:06.000Z"),
        },
        // 压缩记录
        {
          id: "item-6",
          type: "compaction",
          providerTurnId: "turn-2",
          status: "completed",
          beforeTokenCount: 150_000,
          afterTokenCount: 45_000,
          startedAt: utc("2026-12-02T10:01:07.000Z"),
          completedAt: utc("2026-12-02T10:01:08.000Z"),
          updatedAt: utc("2026-12-02T10:01:08.000Z"),
        },
      ],
      visibleTurnItems: [],
    } as unknown as ThreadStructure;

    const metrics = derivePowertoolsMetrics({
      projection,
      contextWindow: null,
      liveTokenUsage: {
        usedTokens: 45_000,
        maxTokens: 200_000,
        promptCacheExpiresAt: "2026-12-02T10:06:00.000Z",
        promptCacheTtlMs: 300_000,
        updatedAt: "2026-12-02T10:01:06.000Z",
      },
      taskList: {
        steps: [
          { id: "s1", text: "步骤 1", status: "completed" },
          { id: "s2", text: "步骤 2", status: "running" },
        ],
      } as never,
      modelRates: {
        "claude-sonnet-4-5": {
          inputCostPerToken: 3 / 1_000_000,
          outputCostPerToken: 15 / 1_000_000,
          cacheReadCostPerToken: 0.3 / 1_000_000,
          cacheCreationCostPerToken: 3.75 / 1_000_000,
        },
      },
      activeModel: "claude-sonnet-4-5",
      providerDriver: "claudeAgent",
      isWorking: false,
      activeWorkStartedAt: null,
      nowMs: Date.parse("2026-12-02T10:02:00.000Z"),
    });

    expect(metrics.turnCount).toBe(2);
    expect(metrics.toolCallCount).toBe(2);
    expect(metrics.stepCount).toBe(4);
    expect(metrics.toolDurationMs).toBe(4_000);
    expect(metrics.modelDurationMs).toBe(12_000);
    expect(metrics.latestTtftMs).toBe(800);
    expect(metrics.avgTtftMs).toBe(1_000);
    // 第 1 轮 600 tok / 6s = 100 tok/s；第 2 轮 480 tok / 6s = 80 tok/s
    expect(metrics.speedSeries).toHaveLength(2);
    expect(metrics.peakTokPerSec).toBeCloseTo(100, 3);
    expect(metrics.latestTokPerSec).toBeCloseTo(80, 3);
    expect(metrics.avgTokPerSec).toBeCloseTo(90, 3);
    expect(metrics.totalInputTokens).toBe(22_000);
    expect(metrics.cachedInputTokens).toBe(18_000);
    expect(metrics.cacheHitRate).toBeCloseTo((18_000 / 22_000) * 100, 2);
    expect(metrics.estimatedCostUsd).toBeGreaterThan(0);
    expect(metrics.compaction).toEqual({
      count: 1,
      lastBeforeTokens: 150_000,
      lastAfterTokens: 45_000,
      totalSavedTokens: 105_000,
    });
    expect(metrics.claudeCacheCountdown).toMatchObject({
      remainingMs: 240_000,
      expired: false,
    });
    expect(metrics.doneTasks).toBe(1);
    expect(metrics.totalTasks).toBe(2);
  });

  it("格式化辅助函数输出清晰紧凑", () => {
    expect(formatCompactTokens(850)).toBe("850");
    expect(formatCompactTokens(12_450)).toBe("12.4K");
    expect(formatCompactTokens(1_250_000)).toBe("1.25M");
    expect(formatCompactDuration(420)).toBe("420ms");
    expect(formatCompactDuration(3_400)).toBe("3.4s");
    expect(formatCompactDuration(135_000)).toBe("2m 15s");
    expect(formatEstimatedCost(0.0234)).toBe("$0.0234");
    expect(formatEstimatedCost(1.567)).toBe("$1.567");
  });
});
