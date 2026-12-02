import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { OmpSettings, PiSettings } from "./settings.ts";

export const piClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("pi"),
  label: "Pi",
  acpRegistryAgentIds: ["pi-acp"],
  settingsSchema: PiSettings,
  icon: {
    viewBox: "165.29 165.29 469.43 469.43",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65Z",
        fillRule: "evenodd",
      },
      { d: "M517.36 400H634.72V634.72H517.36Z" },
    ],
  },
});

export const ompClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("omp"),
  label: "OMP",
  settingsSchema: OmpSettings,
  icon: {
    viewBox: "0 0 120 90",
    fill: { light: "#f97316", dark: "#f97316" },
    paths: [
      {
        d: "M12 8h96a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H12a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm15 12h8a2 2 0 0 1 2 2v58a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V22a2 2 0 0 1 2-2Zm50 0h8a2 2 0 0 1 2 2v41a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2V22a2 2 0 0 1 2-2Z",
        fill: { light: "#626262", dark: "#fafafa" },
      },
      {
        d: "M74 55h14a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H74a3 3 0 0 1-3-3V58a3 3 0 0 1 3-3ZM16 14a2 2 0 1 0 4 0 2 2 0 1 0-4 0Zm84 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0Z",
      },
      {
        d: "M77 59h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Zm6 0h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z",
        fill: { light: "#0d0d0d", dark: "#0d0d0d" },
      },
    ],
  },
});
