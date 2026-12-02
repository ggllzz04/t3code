import { describe, expect, it } from "vite-plus/test";

import {
  parseAntigravityCliUsageOutput,
  parseAntigravityResetTimestamp,
} from "./antigravityCliUsageLimits.ts";

describe("parseAntigravityResetTimestamp", () => {
  it("按东八区解析 CST 时间并过滤 Epoch 0 占位时间", () => {
    expect(parseAntigravityResetTimestamp("2026-12-08 14:04 CST", 480)).toBe(
      "2026-12-08T06:04:00.000Z",
    );
    expect(parseAntigravityResetTimestamp("1970-01-01 08:00 CST", 480)).toBeUndefined();
  });

  it("兼容 ISO-8601 时间戳格式", () => {
    expect(parseAntigravityResetTimestamp("2026-12-08T06:04:00Z", 480)).toBe(
      "2026-12-08T06:04:00.000Z",
    );
  });
});

describe("parseAntigravityCliUsageOutput", () => {
  const checkedAt = "2026-12-02T14:40:00.000Z";

  it("解析真实多空格对齐的 `agy -p /usage` 输出", () => {
    const sample = [
      "Quota:",
      "Gemini Models          Weekly Limit Remaining     86%   2026-12-08 14:04 CST",
      "Gemini Models          Five Hour Limit Remaining  90%   2026-12-03 01:04 CST",
      "Claude and GPT models  Weekly Limit Remaining     100%  1970-01-01 08:00 CST",
      "Claude and GPT models  Five Hour Limit Remaining  100%  1970-01-01 08:00 CST",
    ].join("\n");

    const result = parseAntigravityCliUsageOutput(sample, checkedAt, {
      localTimezoneOffsetMinutes: 480,
    });

    expect(result.unavailable).toBeUndefined();
    expect(result.windows).toEqual([
      {
        id: "agy_claude_gpt_5h",
        kind: "session",
        label: "Claude / GPT 5h",
        usedPercent: 0,
        windowDurationMins: 300,
      },
      {
        id: "agy_gemini_5h",
        kind: "session",
        label: "Gemini 5h",
        usedPercent: 10,
        resetsAt: "2026-12-02T17:04:00.000Z",
        windowDurationMins: 300,
      },
      {
        id: "agy_claude_gpt_weekly",
        kind: "weekly",
        label: "Claude / GPT Weekly",
        usedPercent: 0,
        windowDurationMins: 10080,
      },
      {
        id: "agy_gemini_weekly",
        kind: "weekly",
        label: "Gemini Weekly",
        usedPercent: 14,
        resetsAt: "2026-12-08T06:04:00.000Z",
        windowDurationMins: 10080,
      },
    ]);
  });

  it("兼容制表符分隔与 ISO 重置时间", () => {
    const sample = [
      "Gemini Models\tFive Hour Limit Remaining\t75%\t2026-12-03T01:04:00Z",
      "Claude and GPT models\tWeekly Limit Remaining\t40%\t2026-12-09T00:00:00Z",
    ].join("\n");

    const result = parseAntigravityCliUsageOutput(sample, checkedAt, {
      localTimezoneOffsetMinutes: 480,
    });

    expect(result.windows).toHaveLength(2);
    expect(result.windows[0]).toMatchObject({
      id: "agy_gemini_5h",
      usedPercent: 25,
      resetsAt: "2026-12-03T01:04:00.000Z",
    });
    expect(result.windows[1]).toMatchObject({
      id: "agy_claude_gpt_weekly",
      usedPercent: 60,
      resetsAt: "2026-12-09T00:00:00.000Z",
    });
  });

  it("空输出或不可识别内容降级为 probeFailed", () => {
    const result = parseAntigravityCliUsageOutput("Error: not logged in", checkedAt);
    expect(result.unavailable?.reason).toBe("probeFailed");
    expect(result.windows).toEqual([]);
  });
});
