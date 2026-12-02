import { IsoDateTime, type ThreadId } from "@t3tools/contracts";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import {
  AGENT_SESSION_IMPORT_EVENT_PREFIX,
  importedMessageEvents,
} from "../orchestration-v2/importedHistory.ts";

const decodeMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.NonEmptyString,
      createdAt: IsoDateTime,
    }),
  ),
);

const quote = Schema.encodeSync(Schema.fromJsonString(Schema.String));

export const makeOmpTerminalHistory = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sink = yield* EventSinkV2;
  return Effect.fn("OmpTerminal.captureHistory")(function* (
    threadId: ThreadId,
    sessionFile: string,
  ) {
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-omp-terminal-" });
    const batch = `terminal:${yield* randomUuidV4}`;
    const messages = path.join(directory, "messages.jsonl");
    const extension = path.join(directory, "history.mjs");
    yield* fs.writeFileString(messages, "", { mode: 0o600 });
    // Capture this writer's events. Diffing the journal on exit could import another
    // process's turns after a failed lease acquisition or a switch of native session.
    yield* fs.writeFileString(
      extension,
      `import { appendFileSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
export default function (api) {
  if (!isMainThread) return;
  api.registerFlag("t3-terminal-history", { type: "boolean" });
  api.on("message_end", ({ message }, ctx) => {
    if (!process.argv.includes("--t3-terminal-history") || ctx.agent?.kind === "sub" || ctx.sessionManager.getSessionFile() !== ${quote(sessionFile)}) return;
    if (message.role !== "user" && message.role !== "assistant") return;
    const text = typeof message.content === "string" ? message.content : Array.isArray(message.content)
      ? message.content.filter(part => part?.type === "text" && typeof part.text === "string").map(part => part.text).join("\\n") : "";
    if (!text.trim()) return;
    const timestamp = new Date(message.timestamp ?? Date.now());
    const createdAt = Number.isNaN(timestamp.getTime()) ? new Date().toISOString() : timestamp.toISOString();
    appendFileSync(${quote(messages)}, JSON.stringify({ role: message.role, text, createdAt }) + "\\n");
  });
}
`,
      { mode: 0o600 },
    );
    yield* Effect.addFinalizer(() => {
      let index = 0;
      return fs.stream(messages).pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.length > 0),
        Stream.mapEffect((line) => decodeMessage(line)),
        Stream.runForEach((message) =>
          sink.write({
            events: importedMessageEvents({
              prefix: AGENT_SESSION_IMPORT_EVENT_PREFIX,
              threadId,
              message,
              index: index++,
              batch,
            }),
          }),
        ),
        Effect.catchCause(() =>
          Effect.logError("Could not copy OMP terminal messages into the T3 conversation.", {
            threadId,
          }),
        ),
      );
    });
    return ["--extension", extension, "--t3-terminal-history"] as const;
  });
});
