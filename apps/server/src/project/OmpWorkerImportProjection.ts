import {
  ProviderDriverKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import { contentText, piToolPresentation } from "@t3tools/provider-pi/server/piToolPresentation";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
} from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { OmpWorkerJournal } from "./OmpJournalImport.ts";

const driver = ProviderDriverKind.make("omp");
type JournalEventType =
  | "thread.created"
  | "node.updated"
  | "message.updated"
  | "turn-item.updated"
  | "subagent.updated";
type JournalProjection = {
  [K in JournalEventType]: Omit<Extract<OrchestrationV2DomainEvent, { type: K }>, "id">;
}[JournalEventType];

/** Imported workers have a transcript and a parent, but never own a resumable provider thread. */
export function ompWorkerEvents(
  parent: OrchestrationV2AppThread,
  journals: ReadonlyArray<OmpWorkerJournal>,
  derive: IdAllocatorV2Derive,
) {
  const events: Array<JournalProjection> = [];
  const identity = (thread: OrchestrationV2AppThread, kind: string, id: string) => ({
    driver,
    nativeItemId: JSON.stringify(["omp-import", thread.id, kind, id]),
  });
  const rootId = (thread: OrchestrationV2AppThread) =>
    derive.nodeFromProviderItem(identity(thread, "root", ""));
  const nodeEvent = (node: OrchestrationV2ExecutionNode, at: DateTime.Utc) =>
    events.push({
      type: "node.updated",
      threadId: node.threadId,
      occurredAt: at,
      payload: node,
    });
  const root = (
    thread: OrchestrationV2AppThread,
    status: OrchestrationV2ExecutionNode["status"],
    at: DateTime.Utc,
  ) =>
    nodeEvent(
      {
        id: rootId(thread),
        threadId: thread.id,
        runId: null,
        rootNodeId: rootId(thread),
        parentNodeId: null,
        kind: "root_turn",
        status,
        countsForRun: false,
        providerThreadId: thread.activeProviderThreadId,
        providerTurnId: null,
        nativeItemRef: null,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: thread.createdAt,
        completedAt: at,
      },
      at,
    );
  const visit = (owner: OrchestrationV2AppThread, worker: OmpWorkerJournal) => {
    const { task } = worker;
    const key = identity(owner, "worker", task.id);
    const id = derive.nodeFromProviderItem(key);
    const providerInstanceId = owner.providerInstanceId;
    const at = DateTime.makeUnsafe(worker.timestamp);
    const child = makeSubagentChildThread({
      parentThread: owner,
      childThreadId: derive.subagentThread({
        driver,
        providerInstanceId,
        nativeThreadId: key.nativeItemId,
      }),
      parentNodeId: id,
      activeProviderThreadId: null,
      providerInstanceId,
      modelSelection: task.model
        ? { instanceId: providerInstanceId, model: task.model }
        : owner.modelSelection,
      title: task.id,
      now: at,
      createdBy: "agent",
      creationSource: "provider",
    });
    const last = worker.entries.at(-1)?.timestamp;
    const end = (last && Option.getOrUndefined(DateTime.make(last))) || at;
    const nativeTaskRef = { driver, nativeId: task.id, strength: "strong" as const };
    const parentNodeId = rootId(owner);
    const common = {
      threadId: owner.id,
      runId: null,
      providerThreadId: owner.activeProviderThreadId,
      status: task.status,
      startedAt: at,
      completedAt: end,
    };
    nodeEvent(
      {
        ...common,
        id,
        parentNodeId,
        rootNodeId: parentNodeId,
        kind: "subagent",
        countsForRun: false,
        providerTurnId: null,
        nativeItemRef: nativeTaskRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
      },
      end,
    );
    const card = {
      ...common,
      id,
      parentNodeId,
      origin: "provider_native" as const,
      createdBy: "agent" as const,
      driver,
      providerInstanceId,
      childThreadId: child.id,
      nativeTaskRef,
      ...(owner.id === parent.id && task.status === "completed"
        ? { nativeWorkerSessionId: worker.sessionId }
        : {}),
      prompt: task.prompt,
      title: task.id,
      model: task.model,
      result: task.result,
      updatedAt: end,
    };
    events.push(
      {
        type: "subagent.updated",
        threadId: owner.id,
        occurredAt: end,
        payload: card,
      },
      {
        type: "turn-item.updated",
        threadId: owner.id,
        occurredAt: end,
        payload: {
          ...common,
          id: derive.turnItemFromProviderItem(key),
          nodeId: id,
          providerTurnId: null,
          nativeItemRef: nativeTaskRef,
          parentItemId: null,
          ordinal: task.ordinal,
          title: task.id,
          updatedAt: end,
          type: "subagent",
          subagentId: id,
          origin: card.origin,
          driver,
          providerInstanceId,
          childThreadId: child.id,
          prompt: task.prompt,
          result: task.result,
        },
      },
      {
        type: "thread.created",
        threadId: child.id,
        occurredAt: at,
        payload: child,
      },
    );
    root(child, task.status, end);
    const results = new Map<string, (typeof worker.entries)[number]>();
    for (const entry of worker.entries) {
      const msg = entry.omp?.message;
      if (msg?.role === "toolResult" && msg.toolCallId) results.set(msg.toolCallId, entry);
    }
    for (const [index, entry] of worker.entries.entries()) {
      const msg = entry.omp?.message;
      if (!entry.id || !msg) continue;
      const now = (entry.timestamp && Option.getOrUndefined(DateTime.make(entry.timestamp))) || at;
      const blocks = typeof msg.content === "string" ? undefined : msg.content;
      const text = contentText(msg.content);
      if (msg.role === "user" || msg.role === "assistant") {
        if (text) {
          const k = identity(child, "entry", entry.id);
          const { message, turnItem } = makeSubagentConversationArtifacts({
            messageId: derive.messageFromProviderItem(k),
            turnItemId: derive.turnItemFromProviderItem(k),
            threadId: child.id,
            rootNodeId: rootId(child),
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: { driver, strength: "strong", nativeId: entry.id },
            senderThreadId: owner.id,
            role: msg.role,
            text,
            ordinal: index + 1,
            now,
          });
          events.push(
            {
              type: "message.updated",
              threadId: child.id,
              occurredAt: now,
              payload: message,
            },
            {
              type: "turn-item.updated",
              threadId: child.id,
              occurredAt: now,
              payload: turnItem,
            },
          );
        }
        if (msg.role === "assistant")
          for (const block of blocks ?? []) {
            if (block.type !== "toolCall" || !block.id || !block.name) continue;
            const k = identity(child, "tool", block.id);
            const result = results.get(block.id);
            const resultMessage = result?.omp?.message;
            const finishedAt =
              (result?.timestamp && Option.getOrUndefined(DateTime.make(result.timestamp))) || now;
            const status = resultMessage
              ? resultMessage.isError
                ? "failed"
                : "completed"
              : "interrupted";
            const nodeId = derive.nodeFromProviderItem(k);
            const item: OrchestrationV2TurnItem = {
              id: derive.turnItemFromProviderItem(k),
              threadId: child.id,
              runId: null,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: { driver, nativeId: block.id, strength: "strong" },
              parentItemId: null,
              ordinal: index + 1,
              status,
              ...piToolPresentation(block.name, block.arguments, resultMessage, {
                isOmp: true,
                isError: status === "failed",
              }),
              startedAt: now,
              completedAt: finishedAt,
              updatedAt: finishedAt,
            };
            nodeEvent(
              {
                id: nodeId,
                threadId: child.id,
                runId: null,
                kind: "tool_call",
                rootNodeId: rootId(child),
                parentNodeId: rootId(child),
                countsForRun: false,
                status,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: item.nativeItemRef,
                runtimeRequestId: null,
                checkpointScopeId: null,
                startedAt: now,
                completedAt: finishedAt,
              },
              finishedAt,
            );
            events.push({
              type: "turn-item.updated",
              threadId: child.id,
              occurredAt: finishedAt,
              payload: item,
            });
          }
      }
    }
    for (const nested of worker.children) visit(child, nested);
  };
  if (journals.length) root(parent, "completed", parent.createdAt);
  for (const journal of journals) visit(parent, journal);
  return events;
}
