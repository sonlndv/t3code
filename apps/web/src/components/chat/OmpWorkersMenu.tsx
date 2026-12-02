import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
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
  return (
    <>
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-xs font-medium">{title}</span>
        {prompt && prompt !== title ? (
          <span className="block truncate text-2xs font-normal text-muted-foreground">
            {prompt}
          </span>
        ) : null}
      </span>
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
  const trigger = useSideThreadTrigger();
  const hidden = useHiddenThreadKeys();
  const rolledBack = new Set<RunId>();
  for (const run of props.projection.runs) {
    if (run.status === "rolled_back") rolledBack.add(run.id);
  }
  const workers = props.projection.subagents.filter(
    (agent): agent is OrchestrationV2Subagent & { childThreadId: ThreadId } =>
      agent.driver === "omp" &&
      agent.origin === "provider_native" &&
      agent.childThreadId !== null &&
      (agent.runId === null || !rolledBack.has(agent.runId)) &&
      !hidden.has(threadKey({ environmentId: props.environmentId, threadId: agent.childThreadId })),
  );
  workers.sort(
    (a, b) =>
      Number(isOrchestrationV2WorkActive(b.status)) - Number(isOrchestrationV2WorkActive(a.status)),
  );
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
  return (
    <div role="group" aria-label={label} className="mb-1.5 flex min-w-0 items-center gap-1">
      <Button
        variant="outline"
        size="sm-multiline"
        className="min-w-0 shrink"
        {...trigger((intent) =>
          props.onOpenThread(first.childThreadId, props.environmentId, intent),
        )}
      >
        <GitForkIcon aria-hidden className="size-3.5 shrink-0" />
        {count === 1 ? (
          <span className="text-2xs text-muted-foreground">{gt`Subagent`}</span>
        ) : null}
        <WorkerLabel agent={first} />
        <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </Button>
      {count > 1 ? (
        <Menu>
          <MenuTrigger render={<Button variant="ghost-muted" size="xs" />}>
            {label}
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup
            align="end"
            side="top"
            className="w-80 [&>div]:max-h-[min(20rem,var(--available-height))]"
          >
            {workers.map((agent) => (
              <MenuItem
                key={agent.id}
                {...trigger((intent) =>
                  props.onOpenThread(agent.childThreadId, props.environmentId, intent),
                )}
              >
                <WorkerLabel agent={agent} />
              </MenuItem>
            ))}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
