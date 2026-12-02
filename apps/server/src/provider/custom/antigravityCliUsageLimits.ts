import type { ServerProviderUsageLimits, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  clampPercent,
  makeUnavailableUsageLimits,
  makeUsageLimits,
} from "@t3tools/provider-core/server/usageLimits";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const SESSION_WINDOW_MINS = 5 * 60;
const WEEKLY_WINDOW_MINS = 7 * 24 * 60;
const MONTHLY_WINDOW_MINS = 30 * 24 * 60;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const CLI_TIMEOUT_MS = 20_000;
// Epoch 占位时间戳（如 1970-01-01 08:00 CST）代表该窗口尚未消耗过额度，不展示重置倒计时。
const MIN_VALID_RESET_EPOCH_MS = Date.UTC(1971, 0, 1);

const FALLBACK_AGY_PATHS = ["/opt/homebrew/bin/agy", "/usr/local/bin/agy"] as const;

const KNOWN_TZ_OFFSETS: Readonly<Record<string, string>> = {
  UTC: "Z",
  GMT: "Z",
  HKT: "+08:00",
  SGT: "+08:00",
  JST: "+09:00",
  KST: "+09:00",
  PST: "-08:00",
  PDT: "-07:00",
  EST: "-05:00",
  EDT: "-04:00",
  CET: "+01:00",
  CEST: "+02:00",
};

function formatOffsetMinutes(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMinutes);
  const hours = String(Math.floor(abs / 60)).padStart(2, "0");
  const mins = String(abs % 60).padStart(2, "0");
  return `${sign}${hours}:${mins}`;
}

function currentLocalOffsetMinutes(): number {
  const local = DateTime.setZone(DateTime.nowUnsafe(), DateTime.zoneMakeLocal());
  return Math.round(DateTime.zonedOffset(local) / 60_000);
}

/** 解析 `agy -p /usage` 中的重置时间，兼容 ISO-8601 与 `YYYY-MM-DD HH:MM CST` 格式。 */
export function parseAntigravityResetTimestamp(
  raw: string,
  localTimezoneOffsetMinutes = currentLocalOffsetMinutes(),
): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "-" || /^n\/?a$/i.test(trimmed)) return undefined;

  let epochMs = Number.NaN;

  // ISO-8601 格式（YYYY-MM-DDT...）直接交由标准解析，避免将 CST/UTC 中的字母 T 误判为 ISO。
  if (/^\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
    epochMs = Date.parse(trimmed);
  } else {
    const match =
      /^(\d{4}-\d{2}-\d{2})[ \t]+(\d{2}:\d{2})(?::(\d{2}))?(?:[ \t]+([A-Za-z0-9:+-]+))?$/.exec(
        trimmed,
      );
    if (match) {
      const [, datePart, timePart, secondPart = "00", tzRaw] = match;
      const tz = tzRaw?.toUpperCase();
      let offsetSuffix: string;
      if (!tz) {
        offsetSuffix = formatOffsetMinutes(localTimezoneOffsetMinutes);
      } else if (/^[+-]\d{2}:?\d{2}$/.test(tz)) {
        offsetSuffix = tz.includes(":") ? tz : `${tz.slice(0, 3)}:${tz.slice(3)}`;
      } else if (tz === "CST") {
        // V8 默认将 CST 视作北美中部 -06:00，需结合本机时区优先识别东八区 CST (+08:00)。
        offsetSuffix = localTimezoneOffsetMinutes === 480 ? "+08:00" : "-06:00";
      } else {
        offsetSuffix = KNOWN_TZ_OFFSETS[tz] ?? formatOffsetMinutes(localTimezoneOffsetMinutes);
      }
      epochMs = Date.parse(`${datePart}T${timePart}:${secondPart}${offsetSuffix}`);
    } else {
      epochMs = Date.parse(trimmed);
    }
  }

  if (!Number.isFinite(epochMs) || epochMs < MIN_VALID_RESET_EPOCH_MS) {
    return undefined;
  }
  const dt = DateTime.make(epochMs);
  return Option.isSome(dt) ? DateTime.formatIso(dt.value) : undefined;
}

function normalizeGroup(groupRaw: string): { readonly slug: string; readonly shortLabel: string } {
  const normalized = groupRaw.trim().toLowerCase();
  if (normalized.includes("gemini")) {
    return { slug: "gemini", shortLabel: "Gemini" };
  }
  if (normalized.includes("claude") || normalized.includes("gpt")) {
    return { slug: "claude_gpt", shortLabel: "Claude / GPT" };
  }
  const slug = normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "antigravity";
  return { slug, shortLabel: groupRaw.trim() };
}

function normalizeWindowKind(windowRaw: string): {
  readonly idSuffix: string;
  readonly kind: ServerProviderUsageWindow["kind"];
  readonly labelSuffix: string;
  readonly windowDurationMins?: number;
  readonly rank: number;
} {
  const lower = windowRaw.trim().toLowerCase();
  if (
    lower.includes("five hour") ||
    lower.includes("5 hour") ||
    lower.includes("5h") ||
    lower.includes("session")
  ) {
    return {
      idSuffix: "5h",
      kind: "session",
      labelSuffix: "5h",
      windowDurationMins: SESSION_WINDOW_MINS,
      rank: 0,
    };
  }
  if (lower.includes("weekly") || lower.includes("7 day") || lower.includes("7d")) {
    return {
      idSuffix: "weekly",
      kind: "weekly",
      labelSuffix: "Weekly",
      windowDurationMins: WEEKLY_WINDOW_MINS,
      rank: 1,
    };
  }
  if (lower.includes("monthly") || lower.includes("30 day")) {
    return {
      idSuffix: "monthly",
      kind: "monthly",
      labelSuffix: "Monthly",
      windowDurationMins: MONTHLY_WINDOW_MINS,
      rank: 2,
    };
  }
  const slug = lower.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "limit";
  return {
    idSuffix: slug,
    kind: "other",
    labelSuffix: windowRaw.trim(),
    rank: 3,
  };
}

// 兼容纯制表符分隔或多空格对齐的表格行。
function splitQuotaColumns(line: string): readonly string[] {
  if (line.includes("\t")) {
    return line
      .split("\t")
      .map((cell) => cell.trim())
      .filter((cell) => cell.length > 0);
  }
  return line
    .trim()
    .split(/\s{2,}/)
    .map((cell) => cell.trim())
    .filter((cell) => cell.length > 0);
}

/** 解析 `agy -p /usage` 标准输出为 T3 Code 标准额度结构。 */
export function parseAntigravityCliUsageOutput(
  stdout: string,
  checkedAt: string,
  options?: { readonly localTimezoneOffsetMinutes?: number },
): ServerProviderUsageLimits {
  const parsed: Array<{
    readonly groupOrder: number;
    readonly kindRank: number;
    readonly window: ServerProviderUsageWindow;
  }> = [];
  const groupOrderMap = new Map<string, number>();

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^quota:?$/i.test(line)) continue;
    const cols = splitQuotaColumns(line);
    if (cols.length < 3) continue;

    const percentIdx = cols.findIndex((cell) => /^\d+(?:\.\d+)?%$/.test(cell));
    if (percentIdx < 2) continue;

    const groupRaw = cols[0]!;
    const windowRaw = cols.slice(1, percentIdx).join(" ");
    const remaining = Number.parseFloat(cols[percentIdx]!.slice(0, -1));
    if (!Number.isFinite(remaining)) continue;

    const resetRaw = cols.slice(percentIdx + 1).join(" ");
    const resetsAt = parseAntigravityResetTimestamp(resetRaw, options?.localTimezoneOffsetMinutes);
    const group = normalizeGroup(groupRaw);
    const windowMeta = normalizeWindowKind(windowRaw);
    if (!groupOrderMap.has(group.slug)) {
      groupOrderMap.set(group.slug, groupOrderMap.size);
    }

    const isUsedMetric = /\bused\b/i.test(windowRaw) && !/\bremaining\b/i.test(windowRaw);
    const usedPercent = clampPercent(isUsedMetric ? remaining : 100 - remaining);

    parsed.push({
      groupOrder: groupOrderMap.get(group.slug)!,
      kindRank: windowMeta.rank,
      window: {
        id: `agy_${group.slug}_${windowMeta.idSuffix}`,
        kind: windowMeta.kind,
        label: `${group.shortLabel} ${windowMeta.labelSuffix}`,
        usedPercent,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
        ...(windowMeta.windowDurationMins !== undefined
          ? { windowDurationMins: windowMeta.windowDurationMins }
          : {}),
      },
    });
  }

  if (parsed.length === 0) {
    return makeUnavailableUsageLimits({
      checkedAt,
      reason: "probeFailed",
      message: "Could not parse Antigravity quota from `agy -p /usage`.",
    });
  }

  parsed.sort((a, b) => a.groupOrder - b.groupOrder || a.kindRank - b.kindRank);
  return makeUsageLimits({
    checkedAt,
    windows: parsed.map((entry) => entry.window),
  });
}

function buildCliEnvironment(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const existingPath = baseEnv["PATH"] ?? "";
  const extraDirs = ["/opt/homebrew/bin", "/usr/local/bin"].filter(
    (dir) => !existingPath.split(":").includes(dir),
  );
  return {
    ...baseEnv,
    ...(extraDirs.length > 0
      ? { PATH: [existingPath, ...extraDirs].filter(Boolean).join(":") }
      : {}),
  };
}

/** 创建带缓存与防并发锁的 `agy -p /usage` 合规额度探针。 */
export const makeAntigravityCliUsageLimitsProbe = Effect.fn("makeAntigravityCliUsageLimitsProbe")(
  function* (input: { readonly environment: NodeJS.ProcessEnv; readonly cacheTtlMs?: number }) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fileSystem = yield* FileSystem.FileSystem;
    const cacheTtlMs = input.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    const cacheRef = yield* Ref.make<{
      readonly expiresAtMs: number;
      readonly limits: ServerProviderUsageLimits;
    } | null>(null);
    const probeLock = yield* Semaphore.make(1);

    const resolveExecutable = Effect.fn("AntigravityCliUsageLimits.resolveExecutable")(
      function* () {
        const override = input.environment["T3CODE_ANTIGRAVITY_CLI_PATH"]?.trim();
        if (override) return override;
        for (const candidate of FALLBACK_AGY_PATHS) {
          const exists = yield* fileSystem
            .exists(candidate)
            .pipe(Effect.catchCause(() => Effect.succeed(false)));
          if (exists) return candidate;
        }
        return "agy";
      },
    );

    const runProbe = Effect.fn("AntigravityCliUsageLimits.runProbe")(function* () {
      const checkedAt = DateTime.formatIso(yield* DateTime.now);
      const command = yield* resolveExecutable();
      const env = buildCliEnvironment(input.environment);

      const output = yield* Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make(command, ["-p", "/usage"], {
              env,
              extendEnv: false,
              shell: false,
            }),
          );
          const stdoutFiber = yield* child.stdout.pipe(
            Stream.decodeText(),
            Stream.runFold(
              () => "",
              (acc, chunk) => acc + chunk,
            ),
            Effect.forkScoped,
          );
          yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkScoped);
          const exitCode = yield* child.exitCode;
          const stdout = yield* Fiber.await(stdoutFiber).pipe(
            Effect.map((exit) => (exit._tag === "Success" ? exit.value : "")),
          );
          return { exitCode: Number(exitCode), stdout };
        }),
      ).pipe(
        Effect.timeoutOption(CLI_TIMEOUT_MS),
        Effect.catchCause(() => Effect.succeedNone),
      );

      if (Option.isNone(output) || output.value.exitCode !== 0) {
        return makeUnavailableUsageLimits({
          checkedAt,
          reason: "probeFailed",
          message: "Could not read Antigravity quota via `agy -p /usage`.",
        });
      }
      return parseAntigravityCliUsageOutput(output.value.stdout, checkedAt);
    });

    const checkUsageLimits: Effect.Effect<ServerProviderUsageLimits> = probeLock.withPermit(
      Effect.gen(function* () {
        const nowMs = yield* Clock.currentTimeMillis;
        const cached = yield* Ref.get(cacheRef);
        if (cached !== null && nowMs < cached.expiresAtMs) {
          return cached.limits;
        }
        const limits = yield* runProbe();
        if (limits.unavailable === undefined) {
          yield* Ref.set(cacheRef, { expiresAtMs: nowMs + cacheTtlMs, limits });
        }
        return limits;
      }),
    );

    const invalidateCache = Ref.set(cacheRef, null);

    return {
      checkUsageLimits,
      invalidateCache,
    } as const;
  },
);
