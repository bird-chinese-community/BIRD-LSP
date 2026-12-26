import {
  commands,
  StatusBarAlignment,
  ThemeColor,
  window,
  type Disposable,
  type TextDocument,
} from "vscode";

import { BIRD_COMMAND_IDS } from "../commands/index.js";
import { EXTENSION_NAME, LANGUAGE_ID } from "../constants.js";
import { describeBirdStatus, type BirdStatusSnapshot } from "./presentation.js";

export type { BirdStatusSnapshot } from "./presentation.js";

export interface BirdStatusBarManager extends Disposable {
  render: (snapshot: BirdStatusSnapshot) => void;
}

const SHOW_STATUS = "bird2-lsp.showStatus";

export const createBirdStatusBarManager = (): BirdStatusBarManager => {
  const item = window.createStatusBarItem(
    "bird2-lsp.status",
    StatusBarAlignment.Right,
    100,
  );
  item.name = `${EXTENSION_NAME} Status`;
  item.command = SHOW_STATUS;

  let current:
    | {
        document: TextDocument;
        status: ReturnType<typeof describeBirdStatus>;
      }
    | undefined;

  const command = commands.registerCommand(SHOW_STATUS, async () => {
    const view = current;
    if (!view || view.document !== window.activeTextEditor?.document) return;

    const action = await window.showQuickPick(view.status.actions, {
      title: view.status.title,
      placeHolder: "Choose a BIRD action",
    });
    // A workspace or editor change can invalidate the offered actions.
    if (
      !action ||
      current !== view ||
      view.document !== window.activeTextEditor?.document
    )
      return;
    await commands.executeCommand(
      action.command === "manageTrust"
        ? "workbench.trust.manage"
        : BIRD_COMMAND_IDS[action.command],
    );
  });

  const render = (snapshot: BirdStatusSnapshot): void => {
    const document = window.activeTextEditor?.document;
    if (document?.languageId !== LANGUAGE_ID) {
      current = undefined;
      item.hide();
      return;
    }

    const status = describeBirdStatus(snapshot, document.uri.scheme === "file");
    current = { document, status };
    item.text = status.text;
    item.tooltip = `${status.title}.\nShow BIRD actions`;
    item.accessibilityInformation = {
      label: `${status.title}. Show BIRD actions`,
      role: "button",
    };
    item.backgroundColor = status.error
      ? new ThemeColor("statusBarItem.errorBackground")
      : undefined;
    item.show();
  };

  return {
    render,
    dispose: () => {
      current = undefined;
      command.dispose();
      item.dispose();
    },
  };
};
