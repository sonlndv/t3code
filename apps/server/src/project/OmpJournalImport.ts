import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { OrchestrationV2Subagent } from "@t3tools/contracts";
import { createTranscriptJsonSelector } from "./AgentSessionJson.ts";

const optionalString = Schema.optional(Schema.String);
const TaskRow = Schema.Struct({
  id: optionalString,
  agent: optionalString,
  status: optionalString,
  task: optionalString,
  assignment: optionalString,
  resolvedModel: optionalString,
  output: optionalString,
  error: optionalString,
  aborted: Schema.optional(Schema.Boolean),
  exitCode: Schema.optional(Schema.Number),
});
const TaskArgs = Schema.Struct({
  tasks: Schema.optional(
    Schema.Array(Schema.Struct({ name: optionalString, task: optionalString })),
  ),
});
const TaskBlock = Schema.Struct({
  type: optionalString,
  text: optionalString,
  name: optionalString,
  id: optionalString,
  arguments: Schema.optional(Schema.Unknown),
});
const OmpMessage = Schema.Struct({
  role: optionalString,
  toolName: optionalString,
  toolCallId: optionalString,
  isError: Schema.optional(Schema.Boolean),
  content: Schema.optional(Schema.Union([Schema.String, Schema.Array(TaskBlock)])),
  structuredContent: Schema.optional(
    Schema.NullOr(Schema.Struct({ exit_code: Schema.optional(Schema.Number) })).pipe(
      Schema.catchDecoding(() => Effect.succeedSome(null)),
    ),
  ),
  details: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        patch: optionalString,
        exitCode: Schema.optional(Schema.Number),
        results: Schema.optional(Schema.Array(TaskRow)),
        progress: Schema.optional(Schema.Array(TaskRow)),
      }),
    ).pipe(Schema.catchDecoding(() => Effect.succeedSome(null))),
  ),
});
export const OmpJournalFields = Schema.Struct({
  parentSession: optionalString,
  parentToolCallId: optionalString,
  message: Schema.optional(OmpMessage),
  customType: optionalString,
  details: Schema.optional(
    Schema.Struct({
      jobs: Schema.optional(
        Schema.Array(
          Schema.Struct({ jobId: optionalString, type: optionalString, status: optionalString }),
        ),
      ),
    }),
  ),
});
const selectWorker = createTranscriptJsonSelector(OmpJournalFields);
const selectRequest = createTranscriptJsonSelector(TaskArgs);
export const selectOmpField = (path: ReadonlyArray<string | number | null>, worker: boolean) =>
  selectWorker(path) &&
  (worker ||
    (!(
      path[0] === "message" &&
      (path[1] === "structuredContent" ||
        (path[1] === "details" && (path[2] === "patch" || path[2] === "exitCode")))
    ) &&
      (path[0] !== "message" ||
        path[1] !== "content" ||
        path[3] !== "arguments" ||
        selectRequest(path.slice(4)))));

export interface OmpJournalEntry {
  readonly type?: string | undefined;
  readonly id?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly omp?: typeof OmpJournalFields.Type | undefined;
}

type Status = OrchestrationV2Subagent["status"];
export interface OmpTaskRef {
  id: string;
  callId: string;
  confirmed: boolean;
  prompt: string;
  status: Status;
  result: string | null;
  model: string | null;
  ordinal: number;
}
export interface OmpWorkerJournal {
  task: OmpTaskRef;
  sessionId: string;
  timestamp: string;
  entries: ReadonlyArray<OmpJournalEntry>;
  children: ReadonlyArray<OmpWorkerJournal>;
}

const decodeArgs = Schema.decodeUnknownOption(TaskArgs);
const validSegment = /^[A-Za-z0-9_-]+$/;
function taskStatus(status: string | undefined): Status {
  return status === "completed" || status === "failed" ? status : "interrupted";
}

/** Result rows carry the allocated id (which may differ from the requested name). */
export function ompTaskRefs(branch: ReadonlyArray<OmpJournalEntry>, parentId?: string) {
  const refs = new Map<string, OmpTaskRef>();
  const valid = (id: string) => {
    const parts = id.split(".");
    return (
      parts.every((part) => validSegment.test(part)) &&
      parts.slice(0, -1).join(".") === (parentId ?? "")
    );
  };
  for (const [index, entry] of branch.entries()) {
    const msg = entry.omp?.message;
    if (entry.type === "message" && msg?.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content as ReadonlyArray<typeof TaskBlock.Type>) {
        if (block.type !== "toolCall" || block.name !== "task" || !block.id) continue;
        const args = decodeArgs(block.arguments);
        if (args._tag === "None") continue;
        for (const task of args.value.tasks ?? []) {
          if (!task.name || !validSegment.test(task.name)) continue;
          const id = parentId ? `${parentId}.${task.name}` : task.name;
          if (!refs.has(id))
            refs.set(id, {
              id,
              callId: block.id,
              confirmed: false,
              prompt: task.task ?? "",
              result: null,
              model: null,
              status: "interrupted",
              ordinal: index + 1,
            });
        }
      }
    } else if (
      entry.type === "message" &&
      msg?.role === "toolResult" &&
      msg.toolName === "task" &&
      msg.toolCallId
    ) {
      for (const row of [...(msg.details?.progress ?? []), ...(msg.details?.results ?? [])]) {
        if (!row.id || !valid(row.id)) continue;
        const previous = refs.get(row.id);
        refs.set(row.id, {
          id: row.id,
          callId: msg.toolCallId,
          confirmed: true,
          prompt: row.assignment ?? row.task ?? previous?.prompt ?? "",
          model: row.resolvedModel ?? previous?.model ?? null,
          result: (row.error || row.output)?.slice(0, 10000) ?? previous?.result ?? null,
          status: row.aborted
            ? "interrupted"
            : row.exitCode === undefined
              ? taskStatus(row.status)
              : row.exitCode || row.error
                ? "failed"
                : "completed",
          ordinal: previous?.ordinal ?? index + 1,
        });
      }
    } else if (entry.type === "custom_message" && entry.omp?.customType === "async-result") {
      for (const job of entry.omp.details?.jobs ?? []) {
        const ref = job.jobId && refs.get(job.jobId);
        if (ref && job.type === "task") ref.status = taskStatus(job.status);
      }
    }
  }
  return refs.values();
}
