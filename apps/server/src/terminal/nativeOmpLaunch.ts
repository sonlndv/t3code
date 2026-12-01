import { NativeOmpTerminalError, type ThreadId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as ServerConfig from "../config.ts";
import { ProviderSessionManagerV2 } from "../orchestration-v2/ProviderSessionManager.ts";
import { ThreadCommandExecutor } from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { ompEnvironmentFingerprint } from "../serverRuntimeState.ts";
import { readServerSettingsFromDisk, ServerSettingsService } from "../serverSettings.ts";

import { makeOmpTerminalHistory } from "./ompTerminalHistory.ts";

const refused = (detail: string) => new NativeOmpTerminalError({ detail });

export const makeNativeOmpLaunch = Effect.fn("terminal.makeNativeOmpLaunch")(function* () {
  const commands = yield* ThreadCommandExecutor;
  const captureHistory = yield* makeOmpTerminalHistory;
  const settings = yield* ServerSettingsService;
  const sql = yield* SqlClient.SqlClient;
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const platform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  return Effect.fn("terminal.prepareNativeOmpHandoff")(function* (
    threadId: ThreadId,
    env: NodeJS.ProcessEnv,
  ) {
    const { nativeOmpInstance, prepareNativeOmpCommand, readNativeThread } = yield* Effect.promise(
      () => import("../cli/threadNative.ts"),
    );
    if (settings.managedPolicy !== undefined)
      return yield* refused("Native OMP is unavailable under this server's managed policy.");
    const disk = yield* Effect.gen(function* () {
      if ((yield* ManagedPolicy.ManagedPolicy).document !== undefined)
        return yield* refused("Native OMP is unavailable under this server's managed policy.");
      return yield* readServerSettingsFromDisk;
    }).pipe(
      Effect.provide(ManagedPolicy.layer),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.mapError(() =>
        refused("Native OMP requires a verified, unmanaged server configuration."),
      ),
    );
    const read = (mode: "handoff" | "released") =>
      readNativeThread(threadId, mode).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.mapError((e) => refused(e.detail)),
      );
    const target = yield* commands.withLock(
      threadId,
      Effect.gen(function* () {
        if (commands.nativeOmpThreads.has(threadId))
          return yield* refused("The previous native OMP process has not exited yet.");
        const target = yield* read("handoff");
        yield* Effect.acquireRelease(
          Effect.sync(() => commands.nativeOmpThreads.add(threadId)),
          () =>
            Effect.sync(() => {
              commands.nativeOmpThreads.delete(threadId);
            }),
        );
        return target;
      }),
    );
    const instance = yield* nativeOmpInstance(disk, target).pipe(
      Effect.mapError((e) => refused(e.detail)),
    );
    if (target.idleSessionId) {
      const manager = yield* Effect.serviceOption(ProviderSessionManagerV2);
      if (Option.isNone(manager))
        return yield* refused("Cannot release the OMP chat session from this connection.");
      // Release only this thread's dedicated idle OMP. The manager checks turns atomically
      // with removal; its event pump may need the command lock while draining.
      yield* manager.value
        .releaseUnlessBusy({
          providerSessionId: target.idleSessionId,
          ownProviderThreadIds: [],
          throughRunOrdinal: 0,
          reason: "manual_shutdown",
          detail: "Switching to native OMP.",
          keepIf: read("handoff").pipe(
            Effect.match({
              onFailure: () => true,
              onSuccess: (current) => current.idleSessionId !== target.idleSessionId,
            }),
          ),
        })
        .pipe(Effect.mapError(() => refused("Could not release the idle OMP chat session.")));
    }
    const current = yield* read("released");
    if (
      current.sessionFile !== target.sessionFile ||
      current.cwd !== target.cwd ||
      current.projectId !== target.projectId ||
      current.instanceId !== target.instanceId
    )
      return yield* refused("The thread's saved OMP session changed during handoff.");
    const launch = yield* prepareNativeOmpCommand(
      current,
      instance,
      env,
      platform,
      ompEnvironmentFingerprint(hostEnv, platform),
    ).pipe(
      Effect.provideService(Path.Path, path),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.mapError((e) => refused(e.message)),
    );
    const historyArgs = yield* captureHistory(threadId, current.sessionFile).pipe(
      Effect.mapError(() => refused("Could not prepare OMP terminal history.")),
    );
    return {
      cwd: current.cwd,
      command: { shell: launch.command, args: [...launch.args, ...historyArgs], env: launch.env },
    };
  });
});
