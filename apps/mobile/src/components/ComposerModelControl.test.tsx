import { ProviderDriverKind } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";

import { ComposerModelControl } from "./ComposerModelControl";

vi.mock("./ComposerToolbar", () => ({
  ComposerInlineControl: ({ renderIcon }: { renderIcon: (size: number) => ReactNode }) =>
    renderIcon(16),
}));
vi.mock("react-native", () => ({ View: "div" }));
vi.mock("react-native-svg", () => ({
  Svg: "svg",
  Defs: "defs",
  LinearGradient: "linearGradient",
  Path: "path",
  Stop: "stop",
}));
vi.mock("expo-image", () => ({ Image: "img" }));
vi.mock("./ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => children }));
vi.mock("../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));

it("keeps OMP branding before the model catalog arrives and does not brand unknown drivers as OpenAI", () => {
  const iconFor = (driver: string | undefined) =>
    renderToStaticMarkup(
      <ComposerModelControl
        modelOption={null}
        provider={driver === undefined ? undefined : ProviderDriverKind.make(driver)}
        selection={null}
        prompt=""
        surfaceColor="#111"
        onPress={vi.fn()}
      />,
    );
  expect(iconFor("omp")).toContain('fill="#f97316"');
  expect(iconFor("codex")).toContain('viewBox="100 100 411 411"');
  expect(iconFor("local-driver")).toBe("LD");
  expect(iconFor(undefined)).toBe("?");
});
