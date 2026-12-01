import { threadKey } from "@t3tools/client-runtime/state/entities";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2ThreadProjection,
  type ThreadId,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { GitForkIcon } from "lucide-react";
import { useHiddenThreadKeys } from "../../state/entities";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuItemDetail, MenuItemLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { threadRelationshipStatusLabel } from "./ThreadRelationshipIcon";

export function OmpWorkersMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "runs" | "subagents">;
  readonly onOpenThread: (id: ThreadId) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const hidden = useHiddenThreadKeys();
  const rolledBack = new Set(
    props.projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const workers = props.projection.subagents.flatMap((agent) => {
    const id = agent.childThreadId;
    if (
      agent.driver !== "omp" ||
      agent.origin !== "provider_native" ||
      id === null ||
      (agent.runId !== null && rolledBack.has(agent.runId)) ||
      hidden.has(threadKey({ environmentId: props.environmentId, threadId: id }))
    )
      return [];
    return [{ agent, id }];
  });
  if (!workers.length) return null;
  workers.sort(
    (a, b) =>
      Number(isOrchestrationV2WorkActive(b.agent.status)) -
      Number(isOrchestrationV2WorkActive(a.agent.status)),
  );
  return (
    <div className="mb-1.5">
      <Menu>
        <MenuTrigger render={<Button variant="outline" size="xs" />}>
          <GitForkIcon aria-hidden />
          {gt("{count, plural, one {{count} subagent} other {{count} subagents}}", {
            count: workers.length,
          })}
        </MenuTrigger>
        <MenuPopup align="start" side="top">
          {workers.map(({ agent, id }) => (
            <MenuItem key={agent.id} onClick={() => props.onOpenThread(id)}>
              <MenuItemLabel>
                {formatSubagentDisplayTitle(agent.title ?? gt("Subagent"))}
              </MenuItemLabel>
              <MenuItemDetail>
                {threadRelationshipStatusLabel(agent.status, messages)}
              </MenuItemDetail>
            </MenuItem>
          ))}
        </MenuPopup>
      </Menu>
    </div>
  );
}
