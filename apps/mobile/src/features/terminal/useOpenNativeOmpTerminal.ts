import { StackActions, useNavigation } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { NATIVE_OMP_TERMINAL_ID } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useRef, useState } from "react";
import * as Dialog from "../../components/ui/Dialog";
import { terminalEnvironment } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import { watchShownPage } from "../threads/threadForkNavigation";

export function useOpenNativeOmpTerminal() {
  const navigation = useNavigation();
  const openTerminal = useAtomCommand(terminalEnvironment.open, { reportFailure: false });
  const pending = useRef(false);
  const [opening, setOpening] = useState(false);
  const gt = useGT();
  const openOmp = async (thread: EnvironmentThreadShell, workspaceRoot: string) => {
    if (pending.current) return;
    const stillOnSourcePage = watchShownPage();
    pending.current = true;
    setOpening(true);
    const { environmentId, id: threadId, worktreePath, title } = thread;
    const result = await openTerminal({
      environmentId,
      input: {
        threadId,
        nativeOmpThreadId: threadId,
        terminalId: NATIVE_OMP_TERMINAL_ID,
        cwd: worktreePath ?? workspaceRoot,
      },
    }).finally(() => {
      pending.current = false;
      setOpening(false);
    });
    if (!navigation.isFocused() || !stillOnSourcePage()) return;
    if (result._tag === "Success") {
      navigation.dispatch(
        StackActions.push("ThreadTerminal", {
          environmentId,
          threadId,
          terminalId: NATIVE_OMP_TERMINAL_ID,
          nativeOmp: { title, cwd: result.value.cwd, fromChat: thread.archivedAt === null },
        }),
      );
    } else if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(gt`Terminal unavailable`, String(squashAtomCommandFailure(result)));
    }
  };
  return { opening, openOmp };
}
