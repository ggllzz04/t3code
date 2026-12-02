import {
  CheckIcon,
  ChevronDownIcon,
  CircleDotIcon,
  CircleIcon,
  ClockIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { TaskListPlan } from "../../session-logic";
import { formatCompactDuration, type PowertoolsSessionMetrics } from "./deriveSessionMetrics";
import { ParticleOrb } from "./ParticleOrb";
import { usePowertoolsCopy } from "./powertoolsCopy";

const PROGRESS_SEGMENTS = 20;

export function TaskOverviewCard({
  plan,
  metrics,
  isWorking,
}: {
  readonly plan: TaskListPlan | null;
  readonly metrics: PowertoolsSessionMetrics;
  readonly isWorking: boolean;
}) {
  const copy = usePowertoolsCopy();
  const [stepsExpanded, setStepsExpanded] = useState(true);
  const steps = plan?.steps ?? [];
  const hasTasks = steps.length > 0;
  const allDone = hasTasks && metrics.doneTasks === metrics.totalTasks && !isWorking;
  const orbState = isWorking ? "working" : allDone ? "completed" : "idle";

  const filledSegments = hasTasks
    ? Math.round(metrics.taskProgressRatio * PROGRESS_SEGMENTS)
    : isWorking
      ? Math.max(2, Math.min(PROGRESS_SEGMENTS - 2, Math.round((metrics.toolCallCount % 16) + 2)))
      : metrics.turnCount > 0
        ? PROGRESS_SEGMENTS
        : 0;
  const activeSegmentIndex = isWorking ? Math.min(PROGRESS_SEGMENTS - 1, filledSegments) : -1;
  const progressPercent = hasTasks
    ? Math.round(metrics.taskProgressRatio * 100)
    : isWorking
      ? null
      : metrics.turnCount > 0
        ? 100
        : 0;

  const runningStep = steps.find((step) => step.status === "running");
  const nextPendingStep = steps.find((step) => step.status === "pending");
  const headline = isWorking
    ? (runningStep?.text ?? copy.working)
    : allDone
      ? copy.allStepsCompleted
      : (nextPendingStep?.text ?? (metrics.turnCount > 0 ? copy.readyForNextTurn : copy.idle));

  const displayElapsedMs = metrics.activeElapsedMs ?? metrics.totalElapsedMs;

  return (
    <div className="rounded-xl border border-border/60 bg-background/45 p-2.5">
      <div className="flex items-center gap-2.5">
        <ParticleOrb state={orbState} size={34} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="truncate text-xs font-medium text-foreground">{headline}</span>
            <span
              className={cn(
                "shrink-0 rounded-full px-1.5 py-0.5 text-3xs font-medium tabular-nums",
                isWorking
                  ? "bg-primary/15 text-primary"
                  : allDone
                    ? "bg-success/15 text-success-foreground"
                    : "bg-muted text-muted-foreground",
              )}
            >
              {hasTasks
                ? `${metrics.doneTasks}/${metrics.totalTasks}`
                : progressPercent !== null
                  ? `${progressPercent}%`
                  : copy.running}
            </span>
          </div>
          <div className="mt-1 flex items-center gap-3 text-2xs text-muted-foreground tabular-nums">
            <span className="inline-flex items-center gap-1" aria-label={copy.toolCallsAria}>
              <WrenchIcon className="size-3 shrink-0" aria-hidden />
              <span>{copy.toolsCount(metrics.toolCallCount, metrics.runningToolCount)}</span>
            </span>
            <span className="inline-flex items-center gap-1" aria-label={copy.elapsedTimeAria}>
              <ClockIcon className="size-3 shrink-0" aria-hidden />
              <span>{formatCompactDuration(displayElapsedMs)}</span>
            </span>
          </div>
        </div>
      </div>

      <div
        className="mt-2.5 grid grid-cols-20 gap-0.75"
        role="progressbar"
        aria-label={copy.taskProgressAria}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progressPercent ?? undefined}
      >
        {Array.from({ length: PROGRESS_SEGMENTS }, (_, index) => {
          const isFilled = index < filledSegments;
          const isActive = index === activeSegmentIndex;
          return (
            <span
              key={index}
              className={cn(
                "h-2 rounded-full transition-colors duration-200",
                isFilled
                  ? allDone
                    ? "bg-success"
                    : "bg-primary"
                  : isActive
                    ? "bg-primary/55"
                    : "bg-muted-foreground/20",
              )}
            />
          );
        })}
      </div>

      {hasTasks ? (
        <div className="mt-2 border-t border-border/50 pt-1.5">
          <button
            type="button"
            className="flex w-full items-center justify-between text-2xs text-muted-foreground hover:text-foreground"
            onClick={() => setStepsExpanded((prev) => !prev)}
            aria-expanded={stepsExpanded}
          >
            <span>{copy.stepsLabel(metrics.doneTasks, metrics.totalTasks)}</span>
            <ChevronDownIcon
              className={cn("size-3 transition-transform", !stepsExpanded && "-rotate-90")}
              aria-hidden
            />
          </button>
          {stepsExpanded ? (
            <ul
              data-thread-details-task-list
              className="mt-1 flex max-h-36 flex-col gap-1 overflow-y-auto pr-0.5 text-2xs"
            >
              {steps.map((step) => (
                <li key={step.id} className="flex min-w-0 items-start gap-1.5 leading-snug">
                  <span
                    aria-hidden
                    className={cn(
                      "mt-0.5 flex shrink-0 items-center [&>svg]:size-3",
                      step.status === "completed"
                        ? "text-success"
                        : step.status === "running"
                          ? "text-primary"
                          : "text-muted-foreground/45",
                    )}
                  >
                    {step.status === "completed" ? (
                      <CheckIcon />
                    ) : step.status === "running" ? (
                      <CircleDotIcon />
                    ) : (
                      <CircleIcon />
                    )}
                  </span>
                  <span
                    className={cn(
                      "min-w-0 flex-1 wrap-anywhere",
                      step.status === "completed"
                        ? "text-muted-foreground/65 line-through decoration-muted-foreground/30"
                        : step.status === "running"
                          ? "font-medium text-foreground"
                          : "text-muted-foreground",
                    )}
                  >
                    {step.text}
                  </span>
                  {step.durationMs !== undefined ? (
                    <span className="shrink-0 text-3xs text-muted-foreground/60 tabular-nums">
                      {formatCompactDuration(step.durationMs)}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
