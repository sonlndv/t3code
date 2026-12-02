import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  formatSubagentDisplayTitle,
  subagentCardDetail,
  subagentDetailPreview,
} from "@t3tools/client-runtime/state/subagent-display";
import {
  workerAttentionLabel,
  workerAttentionRank,
} from "@t3tools/client-runtime/state/thread-subagents";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { part, plural, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, GitForkIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSideThreadTrigger } from "../../hooks/useSideThreadTrigger";
import { cn } from "../../lib/utils";
import { useHiddenThreadKeys } from "../../state/entities";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

function WorkerLabel({ agent }: { agent: OrchestrationV2Subagent }) {
  const gt = useGT();
  const m = useMessages();
  const title = formatSubagentDisplayTitle(agent.title ?? "") || gt`Subagent`;
  const prompt = agent.prompt.trim();
  const model = agent.model?.trim() || agent.modelSelection?.model.trim();
  const detail = subagentCardDetail(subagentDetailPreview(agent));
  return (
    <>
      <SharedTooltipTrigger
        render={<span className="min-w-0 flex-1 text-left" />}
        label={[title, model, prompt !== title && prompt, detail !== prompt && detail]
          .filter(Boolean)
          .join("\n")}
        className="max-w-sm whitespace-pre-wrap break-words"
      >
        <span className="block truncate text-xs font-medium">
          {title}
          {model ? (
            <span className="ms-1.5 font-mono text-2xs text-muted-foreground">
              {gt`Model: ${{ model }}`}
            </span>
          ) : null}
        </span>
        {prompt && prompt !== title ? (
          <span className="block truncate text-2xs font-normal text-muted-foreground">
            {prompt}
          </span>
        ) : null}
        {detail && detail !== prompt && detail !== title ? (
          <span className="block truncate text-2xs font-normal">{detail}</span>
        ) : null}
      </SharedTooltipTrigger>
      <span
        className={cn(
          "shrink-0 text-2xs",
          isOrchestrationV2WorkActive(agent.status)
            ? "text-info"
            : agent.status === "failed"
              ? "text-destructive"
              : "text-muted-foreground",
        )}
      >
        {threadRelationshipStatusLabel(agent.status, m)}
      </span>
    </>
  );
}

export function OmpWorkersMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;
  readonly onOpenThread: (
    id: ThreadId,
    environmentId: EnvironmentId,
    intent: SideThreadOpenIntent,
  ) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const trigger = useSideThreadTrigger();
  const hidden = useHiddenThreadKeys();
  const rolledBack = new Set<RunId>();
  for (const run of props.projection.runs) {
    if (run.status === "rolled_back") rolledBack.add(run.id);
  }
  let live = 0;
  let failed = 0;
  const workers: OrchestrationV2Subagent[] = [];
  for (const agent of props.projection.subagents) {
    if (
      agent.driver !== "omp" ||
      agent.origin !== "provider_native" ||
      (agent.runId !== null && rolledBack.has(agent.runId)) ||
      (agent.childThreadId !== null &&
        hidden.has(
          threadKey({ environmentId: props.environmentId, threadId: agent.childThreadId }),
        ))
    ) {
      continue;
    }
    if (isOrchestrationV2WorkActive(agent.status)) live++;
    else if (agent.status === "failed") failed++;
    workers.push(agent);
  }
  workers.sort((a, b) => workerAttentionRank(a) - workerAttentionRank(b));
  const first = workers[0];
  if (!first) return null;
  const count = workers.length;
  const label = gt`${plural(
    { count },
    {
      one: part`${{ count }} subagent`,
      other: part`${{ count }} subagents`,
    },
  )}`;
  const summary = workerAttentionLabel(live, failed, messages);
  const open = (id: ThreadId | null) =>
    id === null
      ? { disabled: true }
      : trigger((intent) => props.onOpenThread(id, props.environmentId, intent));
  return (
    <div role="group" aria-label={label} className="mb-1.5 flex min-w-0 items-center gap-1">
      <Button
        variant="outline"
        size="sm-multiline"
        className="min-w-0 shrink"
        {...open(first.childThreadId)}
      >
        <GitForkIcon aria-hidden className="size-3.5 shrink-0" />
        {count === 1 ? (
          <span className="text-2xs text-muted-foreground">{gt`Subagent`}</span>
        ) : null}
        <WorkerLabel agent={first} />
        {first.childThreadId !== null ? (
          <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
      </Button>
      {count > 1 ? (
        <Menu>
          <MenuTrigger render={<Button variant="ghost-muted" size="sm-multiline" />}>
            <span className="text-left text-xs">
              {label}
              {summary ? (
                <span
                  className={cn(
                    "block text-2xs tabular-nums",
                    failed > 0 ? "text-destructive" : "text-muted-foreground",
                  )}
                >
                  {summary}
                </span>
              ) : null}
            </span>
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup
            align="end"
            side="top"
            className="w-80 [&>div]:max-h-[min(20rem,var(--available-height))]"
          >
            {workers.map((agent) => (
              <MenuItem key={agent.id} {...open(agent.childThreadId)}>
                <WorkerLabel agent={agent} />
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
