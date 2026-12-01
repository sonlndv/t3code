import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";
import { layerWithRegistry } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";

it.effect("rejects a chat mutation during a native handoff without consuming its command ID", () =>
  Effect.gen(function* () {
    const commands = yield* ThreadCommandExecutor;
    const orchestrator = yield* OrchestratorV2;
    const threadId = ThreadId.make("thread:native-handoff");
    yield* orchestrator.dispatch({
      type: "thread.create",
      commandId: CommandId.make("handoff-create"),
      threadId,
      projectId: ProjectId.make("project:native"),
      createdBy: "user",
      creationSource: "web",
      title: "Original",
      modelSelection: { instanceId: ProviderInstanceId.make("omp"), model: "test-model" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    const rename = {
      type: "thread.metadata.update" as const,
      commandId: CommandId.make("handoff-rename"),
      threadId,
      title: "After return",
    };
    commands.nativeOmpThreads.add(threadId);
    const denied = yield* orchestrator.dispatch(rename).pipe(Effect.flip);
    assert.equal(denied._tag, "OrchestratorDispatchError");
    assert.equal((yield* orchestrator.getThreadProjection(threadId)).thread.title, "Original");
    commands.nativeOmpThreads.delete(threadId);
    yield* orchestrator.dispatch(rename);
    assert.equal((yield* orchestrator.getThreadProjection(threadId)).thread.title, "After return");
  }).pipe(
    Effect.provide(
      layerWithRegistry({ name: "native-omp-dispatch" }, layerFromAdapters([]), {
        runEffectWorker: false,
      }),
    ),
  ),
);
