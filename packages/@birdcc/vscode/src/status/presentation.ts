import type { ClientLifecycleState } from "../client/index.js";
import type { BIRD_COMMAND_IDS } from "../commands/index.js";
import type { ExtensionConfiguration } from "../types.js";

export interface BirdStatusSnapshot {
  readonly isWorkspaceTrusted: boolean;
  readonly lifecycleState: ClientLifecycleState;
  readonly configuration: Pick<
    ExtensionConfiguration,
    "enabled" | "validationEnabled"
  >;
}

interface Action {
  readonly command: keyof typeof BIRD_COMMAND_IDS | "manageTrust";
  readonly label: string;
}

interface Status {
  readonly text: string;
  readonly title: string;
  readonly actions: readonly Action[];
  readonly error?: boolean;
}

const output = {
  command: "showOutputChannel",
  label: "$(output) Show Output",
} as const;
const settings = {
  command: "openSettings",
  label: "$(settings-gear) Open Settings",
} as const;
const restart = {
  command: "restartLanguageServer",
  label: "$(debug-restart) Restart Language Server",
} as const;
const enable = {
  command: "enableLanguageServer",
  label: "$(play) Enable Language Server",
} as const;

export const describeBirdStatus = (
  { isWorkspaceTrusted, lifecycleState, configuration }: BirdStatusSnapshot,
  isFile: boolean,
): Status => {
  if (!isWorkspaceTrusted) {
    return {
      text: "$(shield) BIRD: Restricted",
      title: "BIRD is in Restricted Mode",
      actions: [
        { command: "manageTrust", label: "$(shield) Manage Workspace Trust" },
        settings,
      ],
    };
  }

  const canValidate = configuration.validationEnabled && isFile;
  const documentActions: Action[] = [];
  if (canValidate) {
    documentActions.push({
      command: "validateActiveDocument",
      label: "$(checklist) Validate Saved File",
    });
  }
  documentActions.push({
    command: "formatActiveDocument",
    label: "$(indent) Format Document",
  });

  if (!configuration.enabled) {
    return {
      text: canValidate
        ? "$(checklist) BIRD: Validation"
        : "$(circle-slash) BIRD: Off",
      title: canValidate
        ? "BIRD file validation is enabled"
        : "BIRD language server is off for this document",
      actions: [enable, ...documentActions, output, settings],
    };
  }

  switch (lifecycleState) {
    case "running":
      return {
        text: "$(check) BIRD",
        title: "BIRD language server is running",
        actions: [...documentActions, output, restart, settings],
      };
    case "idle":
      return {
        text: "$(clock) BIRD: Idle",
        title: "BIRD language server is idle",
        actions: [restart, output, ...documentActions, settings],
      };
    case "error":
      return {
        text: "$(error) BIRD: Error",
        title: "BIRD language server failed",
        error: true,
        actions: [output, restart, ...documentActions, settings],
      };
    case "starting":
    case "stopping":
      return {
        text:
          lifecycleState === "starting"
            ? "$(sync~spin) BIRD: Starting"
            : "$(sync~spin) BIRD: Stopping",
        title: `BIRD language server is ${lifecycleState}`,
        actions: [output, settings],
      };
  }
};
