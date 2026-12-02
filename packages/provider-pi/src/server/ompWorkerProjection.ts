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
import {
  contentText,
  isPiShellTool,
  piCommandDelta,
  piToolPresentation,
} from "./piToolPresentation.ts";

const driver = OMP_FLAVOR.driverKind;
const ref = (nativeId: string) => ({ driver, nativeId, strength: "strong" as const });
interface WorkerToolCall {
  name: string;
  args: unknown;
  result: unknown;
  parent: string | undefined;
  ordinal: number;
  startedAt: DateTime.Utc;
  lastPublished: DateTime.Utc;
  outputBytes: number;
}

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
  const openTools = new Map<string, WorkerToolCall>();
  let current:
    | { key: string; ordinal: number; at: DateTime.Utc; lastSent?: number; message: unknown }
    | undefined;
  const publishMessage = Effect.fnUntraced(function* (streaming: boolean, now: DateTime.Utc) {
    if (!current) return;
    const role = string(current.message, "role");
    if (role !== "assistant" && role !== "user") return;
    const text = contentText(field(current.message, "content"));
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
  const publishTool = Effect.fnUntraced(function* (
    id: string,
    call: WorkerToolCall,
    status: "running" | "failed" | "interrupted" | "completed",
    now: DateTime.Utc,
  ) {
    const key = toolIdentity(id);
    const parentKey = call.parent ? toolIdentity(call.parent) : undefined;
    const item = {
      id: derive.turnItemFromProviderItem(key),
      nodeId: derive.nodeFromProviderItem(key),
      threadId: thread.id,
      runId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: ref(id),
      parentItemId: parentKey ? derive.turnItemFromProviderItem(parentKey) : null,
      ordinal: call.ordinal,
      ...piToolPresentation(call.name, call.args, call.result, {
        isOmp: true,
        isError: status === "failed",
      }),
      status,
      startedAt: call.startedAt,
      updatedAt: now,
      completedAt: status === "running" ? null : now,
    } satisfies OrchestrationV2TurnItem;
    call.lastPublished = now;
    yield* emit({
      type: "node.updated",
      driver,
      node: {
        id: item.nodeId,
        threadId: thread.id,
        runId: null,
        parentNodeId: parentKey ? derive.nodeFromProviderItem(parentKey) : rootNodeId,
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
    if (!id) return;
    const previous = openTools.get(id);
    const name = string(event, "toolName") ?? previous?.name;
    if (!name) return;
    const now = yield* DateTime.now;
    const done = type === "tool_execution_end";
    const call = previous ?? {
      name,
      ordinal: nextOrdinal(),
      startedAt: now,
      lastPublished: now,
      args: undefined,
      result: undefined,
      parent: undefined,
      outputBytes: 0,
    };
    call.args = field(event, "args") ?? call.args;
    call.result = field(event, done ? "result" : "partialResult") ?? call.result;
    call.parent = string(event, "parentToolCallId") ?? call.parent;
    if (!previous && !done) openTools.set(id, call);
    if (type === "tool_execution_update") {
      if (isPiShellTool(name)) {
        if (!previous) yield* publishTool(id, call, "running", now);
        const { chunk, totalBytes } = piCommandDelta(call.outputBytes, call.result);
        call.outputBytes = totalBytes;
        if (chunk)
          yield* emit({
            type: "command_output.delta",
            driver,
            threadId: thread.id,
            itemId: derive.turnItemFromProviderItem(toolIdentity(id)),
            chunk,
          });
        return;
      }
      if (previous && DateTime.toEpochMillis(now) - DateTime.toEpochMillis(call.lastPublished) < 50)
        return;
    }
    if (done) openTools.delete(id);
    const failed = field(event, "isError") === true || field(call.result, "isError") === true;
    yield* publishTool(id, call, done ? (failed ? "failed" : "completed") : "running", now);
  });
  const settle = Effect.fnUntraced(function* (
    status: OrchestrationV2Subagent["status"],
    now: DateTime.Utc,
  ) {
    if (current) {
      yield* publishMessage(false, now);
      current = undefined;
    }
    for (const [id, call] of openTools) {
      yield* publishTool(id, call, status === "failed" ? "failed" : "interrupted", now);
    }
    openTools.clear();
    yield* root(status, now);
  });
  return { thread, rootNodeId, observe, settle, nextOrdinal, toolIdentity };
});
