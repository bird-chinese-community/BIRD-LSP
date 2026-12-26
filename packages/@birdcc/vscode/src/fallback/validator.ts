import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { isAbsolute, normalize, relative, resolve } from "node:path";

import {
  DiagnosticSeverity,
  Position,
  Range,
  languages,
  window,
  workspace,
  type Disposable,
  type OutputChannel,
  type TextDocument,
} from "vscode";

import { DEFAULT_VALIDATION_COMMAND, LANGUAGE_ID } from "../constants.js";
import { enforceLargeFileGuard } from "../performance/large-file.js";
import {
  resolveValidationCommandTemplate,
  sanitizeLogMessage,
} from "../security/index.js";
import { showGuidedErrorMessage } from "../support/faq.js";
import type { ExtensionConfiguration } from "../types.js";
import { parseBirdValidationOutput } from "./parser.js";

const VALIDATION_DEBOUNCE_MS = 800;

const execFileAsync = async (
  command: string,
  args: readonly string[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<{ stdout: string; stderr: string }> =>
  new Promise((resolvePromise, rejectPromise) => {
    execFile(
      command,
      [...args],
      { timeout: timeoutMs, signal },
      (error, stdout, stderr) => {
        const normalizedStdout = String(stdout ?? "");
        const normalizedStderr = String(stderr ?? "");

        if (error) {
          const execError = error as Error & {
            stdout?: string;
            stderr?: string;
          };
          execError.stdout = normalizedStdout;
          execError.stderr = normalizedStderr;
          rejectPromise(execError);
          return;
        }

        resolvePromise({
          stdout: normalizedStdout,
          stderr: normalizedStderr,
        });
      },
    );
  });

export interface FallbackValidator {
  activate: (options?: { background?: boolean }) => void;
  refreshConfiguration: () => void;
  validateDocument: (document: TextDocument) => Promise<void>;
  validateActiveEditor: (options?: { saveDirty?: boolean }) => Promise<void>;
  dispose: () => void;
}

const isBirdDocument = (document: TextDocument): boolean =>
  document.languageId === LANGUAGE_ID && document.uri.scheme === "file";

const normalizeForComparison = (filePath: string): string => {
  const normalized = normalize(filePath);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
};

const isPathInsideRoot = (filePath: string, rootPath: string): boolean => {
  const fileNormalized = normalizeForComparison(resolve(filePath));
  const rootNormalized = normalizeForComparison(resolve(rootPath));
  const relPath = relative(rootNormalized, fileNormalized);

  if (!relPath) {
    return true;
  }

  return !relPath.startsWith("..") && !isAbsolute(relPath);
};

const isPathInsideWorkspace = (
  filePath: string,
  workspaceRoots: readonly string[],
): boolean => {
  if (workspaceRoots.length === 0) {
    return true;
  }

  return workspaceRoots.some((workspaceRoot) =>
    isPathInsideRoot(filePath, workspaceRoot),
  );
};

const isWorldWritable = (mode: number): boolean => (mode & 0o002) !== 0;

type FilePermissionCheckResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "world-writable" | "stat-failed";
      readonly details?: string;
    };

const checkFilePermission = async (
  filePath: string,
): Promise<FilePermissionCheckResult> => {
  if (process.platform === "win32") {
    return { ok: true };
  }

  try {
    const fileStat = await stat(filePath);
    if (isWorldWritable(fileStat.mode)) {
      return {
        ok: false,
        reason: "world-writable",
      };
    }

    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      reason: "stat-failed",
      details: sanitizeLogMessage(String(error)),
    };
  }
};

export const createFallbackValidator = (
  getConfiguration: (document: TextDocument) => ExtensionConfiguration,
  outputChannel: OutputChannel,
  isDocumentEligible: (document: TextDocument) => Promise<boolean> = async () =>
    true,
): FallbackValidator => {
  const diagnosticCollection =
    languages.createDiagnosticCollection("bird2-fallback");
  const disposables: Disposable[] = [];
  const warningCache = new Set<string>();
  const guidanceCache = new Set<string>();
  const approvedCustomValidationCommands = new Set<string>();
  const pendingValidationTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  const latestValidationTicketByUri = new Map<string, number>();
  const activeValidations = new Map<string, AbortController>();
  let nextValidationTicket = 0;
  let trustWarningShown = false;
  let backgroundValidationEnabled = false;

  const clearPendingValidationTimer = (uri: string): void => {
    const timer = pendingValidationTimers.get(uri);
    if (!timer) {
      return;
    }

    clearTimeout(timer);
    pendingValidationTimers.delete(uri);
  };

  const isLatestValidationTicket = (uri: string, ticket: number): boolean =>
    latestValidationTicketByUri.get(uri) === ticket;

  const clearDocumentDiagnostics = (document: TextDocument): void => {
    diagnosticCollection.delete(document.uri);
  };

  const approveValidationCommandIfNeeded = async (
    configuration: ExtensionConfiguration,
  ): Promise<boolean> => {
    const commandTemplate = configuration.validationCommand.trim();
    if (commandTemplate === DEFAULT_VALIDATION_COMMAND) {
      return true;
    }

    if (approvedCustomValidationCommands.has(commandTemplate)) {
      return true;
    }

    const selection = await window.showWarningMessage(
      [
        "BIRD2 fallback validation will execute a custom command from workspace settings.",
        "Only allow this if you trust the workspace and command.",
      ].join("\n"),
      { modal: true },
      "Allow in this session",
      "Cancel",
    );
    if (selection !== "Allow in this session") {
      return false;
    }

    approvedCustomValidationCommands.add(commandTemplate);
    return true;
  };

  const runValidation = async (
    document: TextDocument,
    ticket: number,
  ): Promise<void> => {
    const uri = document.uri.toString();
    if (!isLatestValidationTicket(uri, ticket)) {
      return;
    }

    if (!isBirdDocument(document)) {
      return;
    }
    if (document.isDirty) {
      clearDocumentDiagnostics(document);
      outputChannel.appendLine(
        "[bird2-lsp] external validation requires the document to be saved",
      );
      return;
    }
    const configuration = getConfiguration(document);
    if (!configuration.validationEnabled) {
      if (isLatestValidationTicket(uri, ticket)) {
        clearDocumentDiagnostics(document);
      }
      return;
    }

    if (!workspace.isTrusted) {
      if (isLatestValidationTicket(uri, ticket)) {
        clearDocumentDiagnostics(document);
      }
      if (!trustWarningShown) {
        outputChannel.appendLine(
          "[bird2-lsp] workspace is untrusted; skip fallback validation command execution",
        );
        trustWarningShown = true;
      }
      return;
    }

    trustWarningShown = false;
    const guard = await enforceLargeFileGuard({
      document,
      configuration,
      outputChannel,
      featureName: "fallback validation",
      warningCache,
    });
    if (!isLatestValidationTicket(uri, ticket)) {
      return;
    }

    if (guard.skipped) {
      clearDocumentDiagnostics(document);
      return;
    }
    if (!(await isDocumentEligible(document))) {
      if (isLatestValidationTicket(uri, ticket))
        clearDocumentDiagnostics(document);
      return;
    }

    const workspaceRoots = (
      workspace.workspaceFolders?.map((folder) => folder.uri.fsPath) ?? []
    ).filter((path) => path.length > 0);
    if (!isPathInsideWorkspace(document.uri.fsPath, workspaceRoots)) {
      outputChannel.appendLine(
        sanitizeLogMessage(
          `[bird2-lsp] validation command blocked for file outside workspace root: ${document.uri.fsPath}`,
        ),
      );
      clearDocumentDiagnostics(document);
      return;
    }

    const permissionCheck = await checkFilePermission(document.uri.fsPath);
    if (!isLatestValidationTicket(uri, ticket)) {
      return;
    }

    if (!permissionCheck.ok) {
      if (permissionCheck.reason === "world-writable") {
        outputChannel.appendLine(
          sanitizeLogMessage(
            `[bird2-lsp] fallback validation skipped for world-writable file: ${document.uri.fsPath}`,
          ),
        );
      } else {
        outputChannel.appendLine(
          sanitizeLogMessage(
            [
              "[bird2-lsp] fallback validation skipped because file permission check failed:",
              document.uri.fsPath,
              permissionCheck.details ? `(${permissionCheck.details})` : "",
            ]
              .join(" ")
              .trim(),
          ),
        );
      }

      clearDocumentDiagnostics(document);
      return;
    }

    const approved = await approveValidationCommandIfNeeded(configuration);
    if (!isLatestValidationTicket(uri, ticket)) {
      return;
    }

    if (!approved) {
      outputChannel.appendLine(
        "[bird2-lsp] fallback validation command execution cancelled by user",
      );
      clearDocumentDiagnostics(document);
      return;
    }

    const command = resolveValidationCommandTemplate(
      configuration.validationCommand,
      document.uri.fsPath,
    );
    if (!command.ok) {
      outputChannel.appendLine(
        `[bird2-lsp] validation command rejected: ${command.reason}`,
      );
      void showGuidedErrorMessage({
        message:
          "BIRD2 validation command is invalid or unsafe. Open FAQ for valid command examples.",
        faqId: "validation-command-failed",
        dedupeKey: `validation-command-rejected:${command.reason}`,
        dedupeCache: guidanceCache,
      });
      clearDocumentDiagnostics(document);
      return;
    }

    const { command: bin, args } = command.value;
    outputChannel.appendLine(
      sanitizeLogMessage(
        `[bird2-lsp] fallback validate: ${[bin, ...args].join(" ")}`,
      ),
    );

    const controller = new AbortController();
    activeValidations.set(uri, controller);
    try {
      await execFileAsync(
        bin,
        args,
        configuration.validationTimeoutMs,
        controller.signal,
      );
      if (!isLatestValidationTicket(uri, ticket)) {
        return;
      }
      clearDocumentDiagnostics(document);
      if (
        !backgroundValidationEnabled &&
        window.activeTextEditor?.document === document
      ) {
        window.setStatusBarMessage("$(check) BIRD validation passed", 3000);
      }
    } catch (error) {
      if (!isLatestValidationTicket(uri, ticket)) {
        return;
      }

      const typedError = error as {
        code?: string | number;
        stdout?: string;
        stderr?: string;
        message?: string;
      };
      const combinedOutput =
        `${typedError.stdout ?? ""}\n${typedError.stderr ?? ""}`.trim();

      const diagnostics = parseBirdValidationOutput(
        combinedOutput || typedError.message || "bird -p validation failed",
        document.uri,
      );

      if (diagnostics.length === 0) {
        const missing = typedError.code === "ENOENT";
        const message = missing
          ? "VS Code could not find the BIRD validation command. Set its full path in Validation: Command."
          : sanitizeLogMessage(
              typedError.message || "bird -p validation failed",
            );
        diagnosticCollection.set(document.uri, [
          {
            message,
            severity: DiagnosticSeverity.Error,
            source: "bird -p",
            range: document.validateRange(
              new Range(new Position(0, 0), new Position(0, 1)),
            ),
          },
        ]);
        void showGuidedErrorMessage({
          message: missing
            ? message
            : "BIRD validation failed. Check the Problems panel for details.",
          setting: missing ? "bird2-lsp.validation.command" : undefined,
          faqId: "validation-command-failed",
          dedupeKey: missing
            ? "validation-command-missing"
            : `validation-command-runtime:${document.uri.toString()}`,
          dedupeCache: guidanceCache,
        });
        return;
      }

      diagnosticCollection.set(document.uri, diagnostics);
      void showGuidedErrorMessage({
        message:
          "BIRD2 validation command failed. Open FAQ for troubleshooting or report an issue.",
        faqId: "validation-command-failed",
        dedupeKey: `validation-command-runtime:${document.uri.toString()}`,
        dedupeCache: guidanceCache,
      });
    } finally {
      if (activeValidations.get(uri) === controller)
        activeValidations.delete(uri);
    }
  };

  const validateDocument = async (document: TextDocument): Promise<void> => {
    const uri = document.uri.toString();
    clearPendingValidationTimer(uri);
    const ticket = ++nextValidationTicket;
    latestValidationTicketByUri.set(uri, ticket);
    activeValidations.get(uri)?.abort();
    await runValidation(document, ticket);
  };

  const scheduleValidation = (document: TextDocument): void => {
    if (!isBirdDocument(document)) {
      return;
    }

    const uri = document.uri.toString();
    clearPendingValidationTimer(uri);
    const ticket = ++nextValidationTicket;
    latestValidationTicketByUri.set(uri, ticket);
    activeValidations.get(uri)?.abort();

    const timer = setTimeout(() => {
      pendingValidationTimers.delete(uri);
      void runValidation(document, ticket);
    }, VALIDATION_DEBOUNCE_MS);

    pendingValidationTimers.set(uri, timer);
  };

  const validateActiveEditor = async ({
    saveDirty = false,
  }: { saveDirty?: boolean } = {}): Promise<void> => {
    const activeDocument = window.activeTextEditor?.document;
    if (!activeDocument || !isBirdDocument(activeDocument)) {
      return;
    }

    if (activeDocument.isDirty && saveDirty) {
      const selection = await window.showWarningMessage(
        "Save this BIRD2 document before external validation.",
        "Save and Validate",
        "Cancel",
      );
      if (selection !== "Save and Validate" || !(await activeDocument.save()))
        return;
    }

    await validateDocument(activeDocument);
  };

  const refreshConfiguration = (): void => {
    for (const document of workspace.textDocuments) {
      if (!isBirdDocument(document)) continue;
      const uri = document.uri.toString();
      clearPendingValidationTimer(uri);
      latestValidationTicketByUri.delete(uri);
      activeValidations.get(uri)?.abort();
      clearDocumentDiagnostics(document);
      if (backgroundValidationEnabled) scheduleValidation(document);
    }
  };

  const activate = ({
    background = true,
  }: { background?: boolean } = {}): void => {
    backgroundValidationEnabled = background;
    disposables.push(
      workspace.onDidOpenTextDocument((document) => {
        if (background) scheduleValidation(document);
      }),
    );

    disposables.push(
      workspace.onDidSaveTextDocument((document) => {
        if (!background || !getConfiguration(document).validationOnSave) {
          return;
        }

        scheduleValidation(document);
      }),
    );

    disposables.push(
      workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0) {
          return;
        }

        const uri = event.document.uri.toString();
        clearPendingValidationTimer(uri);
        latestValidationTicketByUri.delete(uri);
        activeValidations.get(uri)?.abort();
        clearDocumentDiagnostics(event.document);
      }),
    );

    disposables.push(
      workspace.onDidCloseTextDocument((document) => {
        const uri = document.uri.toString();
        clearPendingValidationTimer(uri);
        latestValidationTicketByUri.delete(uri);
        activeValidations.get(uri)?.abort();
        clearDocumentDiagnostics(document);
      }),
    );

    disposables.push(
      workspace.onDidGrantWorkspaceTrust(() => {
        trustWarningShown = false;
        if (background) void validateActiveEditor();
      }),
    );

    if (background) void validateActiveEditor();
  };

  const dispose = (): void => {
    for (const timer of pendingValidationTimers.values()) {
      clearTimeout(timer);
    }
    pendingValidationTimers.clear();
    latestValidationTicketByUri.clear();
    for (const controller of activeValidations.values()) controller.abort();
    activeValidations.clear();

    for (const disposable of disposables) {
      disposable.dispose();
    }
    disposables.length = 0;
    diagnosticCollection.clear();
    diagnosticCollection.dispose();
  };

  return {
    activate,
    refreshConfiguration,
    validateDocument,
    validateActiveEditor,
    dispose,
  };
};
