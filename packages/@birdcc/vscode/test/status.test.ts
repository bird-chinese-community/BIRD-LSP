import { describe, expect, it } from "vitest";

import {
  describeBirdStatus,
  type BirdStatusSnapshot,
} from "../src/status/presentation.js";

const active = {
  lifecycleState: "running",
  isWorkspaceTrusted: true,
  configuration: { enabled: true, validationEnabled: true },
} as const satisfies BirdStatusSnapshot;

const commands = (snapshot: BirdStatusSnapshot, isFile = true) =>
  describeBirdStatus(snapshot, isFile).actions.map(({ command }) => command);

describe("BIRD status actions", () => {
  it("keeps restarting separate from opening the menu", () => {
    expect(describeBirdStatus(active, true).text).toBe("$(check) BIRD");
    expect(commands(active)).toEqual([
      "validateActiveDocument",
      "formatActiveDocument",
      "showOutputChannel",
      "restartLanguageServer",
      "openSettings",
    ]);
  });

  it("uses the active folder settings even with a running server in another folder", () => {
    const fallback = {
      ...active,
      configuration: { enabled: false, validationEnabled: true },
    };
    expect(describeBirdStatus(fallback, true).text).toContain("Validation");
    expect(commands(fallback)).toContain("enableLanguageServer");
    expect(commands(fallback)).not.toContain("restartLanguageServer");
    expect(commands(fallback)).toContain("validateActiveDocument");
    expect(describeBirdStatus(fallback, false).text).toContain("Off");
  });

  it.each([true, false])(
    "omits unavailable file validation with enabled=%s",
    (enabled) => {
      const status = {
        ...active,
        configuration: { enabled, validationEnabled: false },
      };
      expect(commands(status)).not.toContain("validateActiveDocument");
      expect(commands(status)).toContain("formatActiveDocument");
      expect(commands(active, false)).not.toContain("validateActiveDocument");
      expect(describeBirdStatus(status, true).text).not.toContain("Validation");
    },
  );

  it.each(["starting", "stopping"] as const)(
    "offers only output and settings while %s",
    (lifecycleState) => {
      expect(commands({ ...active, lifecycleState })).toEqual([
        "showOutputChannel",
        "openSettings",
      ]);
    },
  );

  it("prioritizes output on errors and restarting when idle", () => {
    const error = { ...active, lifecycleState: "error" } as const;
    expect(describeBirdStatus(error, true).error).toBe(true);
    expect(commands(error).slice(0, 2)).toEqual([
      "showOutputChannel",
      "restartLanguageServer",
    ]);
    expect(commands({ ...active, lifecycleState: "idle" })[0]).toBe(
      "restartLanguageServer",
    );
    expect(describeBirdStatus(active, true).error).toBeUndefined();
  });

  it("limits restricted workspaces to trust management and settings", () => {
    expect(commands({ ...active, isWorkspaceTrusted: false })).toEqual([
      "manageTrust",
      "openSettings",
    ]);
  });
});
