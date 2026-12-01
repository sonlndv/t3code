import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ThreadId, type OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { expect } from "vite-plus/test";
import { EventSinkV2 } from "../orchestration-v2/EventSink.ts";
import { makeOmpTerminalHistory } from "./ompTerminalHistory.ts";

it.effect(
  "returns this terminal's visible messages to chat, not workers, other journals, or private thinking",
  () => {
    const events: OrchestrationV2DomainEvent[] = [];
    return Effect.gen(function* () {
      const capture = yield* makeOmpTerminalHistory;
      yield* Effect.scoped(
        Effect.gen(function* () {
          const threadId = ThreadId.make("terminal-chat");
          const file = "/workspace/current.jsonl";
          const [, extension, flag] = yield* capture(threadId, file);
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const child = yield* spawner.spawn(
            ChildProcess.make(
              process.execPath,
              [
                "--input-type=module",
                "-e",
                `
        import { pathToFileURL } from 'node:url';
        // The extension is generated in a fresh directory for each terminal.
        const { default: install } = await import(pathToFileURL(process.argv[1]).href);
        let send;
        install({ registerFlag() {}, on(name, fn) { if (name === 'message_end') send = fn; } });
        const emit = (message, journal, kind = 'main') => send({ message }, { agent: { kind }, sessionManager: { getSessionFile: () => journal }});
        const file = process.argv[3];
        emit({ role: 'user', content: 'Inspect' }, file);
        emit({ role: 'assistant', content: [{type:'thinking', thinking:'private'}, {type:'text', text:'Inspected'}] }, file);
        emit({ role: 'toolResult', content: 'file contents' }, file);
        emit({ role: 'assistant', content: 'worker' }, file, 'sub');
        emit({ role: 'assistant', content: 'other conversation' }, file + '-other');
      `,
                "--",
                extension,
                flag,
                file,
              ],
              { stderr: "inherit" },
            ),
          );
          expect(yield* child.exitCode).toBe(0);
        }),
      );
      expect(
        events.flatMap((event) =>
          event.type === "message.updated" ? [[event.payload.role, event.payload.text]] : [],
        ),
      ).toEqual([
        ["user", "Inspect"],
        ["assistant", "Inspected"],
      ]);
      expect(
        events.flatMap((event) => (event.type === "turn-item.updated" ? [event.payload.type] : [])),
      ).toEqual(["user_message", "assistant_message"]);
    }).pipe(
      Effect.provide(
        Layer.merge(
          NodeServices.layer,
          Layer.mock(EventSinkV2)({
            write: (batch) =>
              Effect.sync(() => {
                events.push(...batch.events);
                return [];
              }),
          }),
        ),
      ),
    );
  },
);
