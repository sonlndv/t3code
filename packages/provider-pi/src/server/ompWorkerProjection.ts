import type {
  NodeId,
  OrchestrationV2AppThread,
  OrchestrationV2ExecutionNode,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import type { IdAllocatorV2Derive } from "@t3tools/provider-core/server/IdAllocator";
import type {
  ProviderAdapterV2Event,
  ProviderAdapterV2TurnInput,
} from "@t3tools/provider-core/server/ProviderAdapter";
import {
  makeSubagentChildThread,
  makeSubagentConversationArtifacts,
} from "@t3tools/provider-core/server/subagentProjection";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { piRecordField as field, piRecordString as string } from "./rpc.ts";
import { OMP_FLAVOR } from "./flavor.ts";

const driver = OMP_FLAVOR.driverKind;
const ref = (nativeId: string) => ({ driver, nativeId, strength: "strong" as const });
type DynamicTool = Extract<OrchestrationV2TurnItem, { type: "dynamic_tool" }> & { nodeId: NodeId };

export interface OmpWorkerProjection {
  thread: OrchestrationV2AppThread;
  rootNodeId: NodeId;
  observe(event: unknown): Effect.Effect<void>;
  settle(status: OrchestrationV2Subagent["status"], now: DateTime.Utc): Effect.Effect<void>;
  nextOrdinal(): number;
  toolIdentity(id: string): { driver: typeof driver; nativeItemId: string };
}

// The parent RPC stream is the only reader. Never open the worker session with another OMP process.
export const openOmpWorkerProjection = Effect.fnUntraced(function* (input: {
  derive: IdAllocatorV2Derive;
  emit: (event: ProviderAdapterV2Event) => Effect.Effect<void>;
  owner: ProviderAdapterV2TurnInput;
  parent: OrchestrationV2AppThread;
  subagentId: NodeId;
  id: string;
  title: string;
  text: (content: unknown) => string;
  output: (result: unknown, toolName: string) => unknown;
}) {
  const { derive, emit, owner } = input;
  const startedAt = yield* DateTime.now;
  const thread = makeSubagentChildThread({
    parentThread: input.parent,
    childThreadId: derive.subagentThread({
      driver,
      providerInstanceId: owner.modelSelection.instanceId,
      nativeThreadId: [owner.threadId, owner.providerThread.id, input.subagentId]
        .map(encodeURIComponent)
        .join("/"),
    }),
    parentNodeId: input.subagentId,
    activeProviderThreadId: null,
    providerInstanceId: owner.modelSelection.instanceId,
    modelSelection: owner.modelSelection,
    title: input.title,
    now: startedAt,
    createdBy: "agent",
    creationSource: "provider",
  });
  const identity = (key: string) => ({ driver, nativeItemId: `${input.subagentId}:${key}` });
  const rootNodeId = derive.nodeFromProviderItem(identity("root"));
  const root = (status: OrchestrationV2ExecutionNode["status"], at: DateTime.Utc) =>
    emit({
      type: "node.updated",
      driver,
      node: {
        id: rootNodeId,
        threadId: thread.id,
        runId: null,
        rootNodeId,
        parentNodeId: null,
        kind: "root_turn",
        status,
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: ref(input.id),
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt,
        completedAt: status === "running" ? null : at,
      },
    });
  yield* emit({
    type: "app_thread.created",
    driver,
    appThread: thread,
    ownerRunId: owner.runId,
    createOnly: true,
  });
  yield* root("running", startedAt);

  let ordinal = 0;
  const nextOrdinal = () => ++ordinal;
  const toolIdentity = (id: string) => identity(`tool:${id}`);
  const openTools = new Map<string, DynamicTool>();
  let current:
    | { key: string; ordinal: number; at: DateTime.Utc; lastSent?: number; message: unknown }
    | undefined;
  const publishMessage = Effect.fnUntraced(function* (streaming: boolean, now: DateTime.Utc) {
    if (!current) return;
    const role = string(current.message, "role");
    if (role !== "assistant" && role !== "user") return;
    const text = input.text(field(current.message, "content"));
    if (!text && current.lastSent === undefined) return;
    const id = identity(current.key);
    const { message, turnItem } = makeSubagentConversationArtifacts({
      messageId: derive.messageFromProviderItem(id),
      turnItemId: derive.turnItemFromProviderItem(id),
      threadId: thread.id,
      rootNodeId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: ref(current.key),
      senderThreadId: input.parent.id,
      role,
      text,
      ordinal: current.ordinal,
      now: current.at,
    });
    yield* emit({
      type: "message.updated",
      driver,
      message: { ...message, streaming, updatedAt: now },
    });
    yield* emit({
      type: "turn_item.updated",
      driver,
      turnItem: {
        ...turnItem,
        ...(turnItem.type === "assistant_message" ? { streaming } : {}),
        status: streaming ? "running" : "completed",
        completedAt: streaming ? null : now,
        updatedAt: now,
      },
    });
    current.lastSent = DateTime.toEpochMillis(now);
  });
  const publishTool = Effect.fnUntraced(function* (item: DynamicTool) {
    yield* emit({
      type: "node.updated",
      driver,
      node: {
        id: item.nodeId,
        threadId: thread.id,
        runId: null,
        parentNodeId: rootNodeId,
        rootNodeId,
        kind: "tool_call",
        status: item.status,
        countsForRun: false,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: item.nativeItemRef,
        runtimeRequestId: null,
        checkpointScopeId: null,
        startedAt: item.startedAt,
        completedAt: item.completedAt,
      },
    });
    yield* emit({ type: "turn_item.updated", driver, turnItem: item });
  });
  const observe = Effect.fnUntraced(function* (event: unknown) {
    const type = string(event, "type");
    if (type === "message_start" || type === "message_update" || type === "message_end") {
      const message = field(event, "message");
      const role = string(message, "role");
      if (role !== "assistant" && role !== "user") return;
      const now = yield* DateTime.now;
      if (type === "message_start" || !current) {
        const index = nextOrdinal();
        current = {
          key: `message:${string(event, "messageId") ?? index}`,
          ordinal: index,
          at: now,
          message,
        };
      } else current.message = message;
      if (type === "message_end") {
        yield* publishMessage(false, now);
        current = undefined;
      } else if (
        role === "assistant" &&
        type === "message_update" &&
        (current.lastSent === undefined || DateTime.toEpochMillis(now) - current.lastSent >= 50)
      ) {
        yield* publishMessage(true, now);
      }
      return;
    }
    if (
      type !== "tool_execution_start" &&
      type !== "tool_execution_update" &&
      type !== "tool_execution_end"
    )
      return;
    const id = string(event, "toolCallId");
    const name = string(event, "toolName");
    if (!id || !name) return;
    const now = yield* DateTime.now;
    const previous = openTools.get(id);
    if (
      type === "tool_execution_update" &&
      previous &&
      DateTime.toEpochMillis(now) - DateTime.toEpochMillis(previous.updatedAt) < 50
    )
      return;
    const done = type === "tool_execution_end";
    const output = input.output(field(event, done ? "result" : "partialResult"), name);
    const key = toolIdentity(id);
    const item: DynamicTool = {
      id: derive.turnItemFromProviderItem(key),
      nodeId: derive.nodeFromProviderItem(key),
      threadId: thread.id,
      runId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: ref(id),
      parentItemId: null,
      ordinal: previous?.ordinal ?? nextOrdinal(),
      type: "dynamic_tool",
      title: name,
      toolName: name,
      input: field(event, "args") ?? previous?.input ?? {},
      ...(output === undefined ? {} : { output }),
      status: done ? (field(event, "isError") === true ? "failed" : "completed") : "running",
      startedAt: previous?.startedAt ?? now,
      updatedAt: now,
      completedAt: done ? now : null,
    };
    if (done) openTools.delete(id);
    else openTools.set(id, item);
    yield* publishTool(item);
  });
  const settle = Effect.fnUntraced(function* (
    status: OrchestrationV2Subagent["status"],
    now: DateTime.Utc,
  ) {
    if (current) {
      yield* publishMessage(false, now);
      current = undefined;
    }
    for (const item of openTools.values()) {
      yield* publishTool({
        ...item,
        status: status === "failed" ? "failed" : "interrupted",
        completedAt: now,
        updatedAt: now,
      });
    }
    openTools.clear();
    yield* root(status, now);
  });
  return { thread, rootNodeId, observe, settle, nextOrdinal, toolIdentity };
});
