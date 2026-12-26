import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

const readExtensionManifest = async (): Promise<Record<string, unknown>> => {
  const manifestPath = new URL("../package.json", import.meta.url);
  const manifestText = await readFile(manifestPath, "utf8");
  return JSON.parse(manifestText) as Record<string, unknown>;
};

describe("extension manifest menus", () => {
  it("requires an ESM-capable host for the extension and extension pack", async () => {
    const manifest = await readExtensionManifest();
    const pack = JSON.parse(
      await readFile(
        new URL("../../vscode-pack/package.json", import.meta.url),
        "utf8",
      ),
    ) as { engines: { vscode: string } };

    expect(manifest.type).toBe("module");
    expect(manifest.engines).toEqual({ vscode: "^1.100.0" });
    expect(pack.engines.vscode).toBe("^1.100.0");
  });

  it("offers the same document actions in the editor and command palette", async () => {
    const manifest = await readExtensionManifest();
    const { commands, menus } = manifest.contributes as {
      commands: Array<{ title: string; category: string }>;
      menus: Record<string, Array<{ command: string; when: string }>>;
    };
    for (const { title, category } of commands) {
      expect(title.startsWith(`${category}:`)).toBe(false);
    }
    const documentCommands = [
      {
        command: "bird2-lsp.formatActiveDocument",
        when: "!inOutput && resourceLangId == bird2 && isWorkspaceTrusted",
      },
      {
        command: "bird2-lsp.validateActiveDocument",
        when: "!inOutput && resourceLangId == bird2 && isWorkspaceTrusted && resourceScheme == file && config.bird2-lsp.validation.enabled",
      },
    ];
    for (const item of documentCommands) {
      expect(menus["editor/context"]).toContainEqual(
        expect.objectContaining(item),
      );
      expect(menus.commandPalette).toContainEqual(item);
    }
    expect(menus.commandPalette).toContainEqual({
      command: "bird2-lsp.showStatus",
      when: "!inOutput && resourceLangId == bird2",
    });
  });

  it("includes command activation events for bird2 commands", async () => {
    const manifest = await readExtensionManifest();
    const activationEvents = (manifest.activationEvents as string[]) ?? [];

    expect(activationEvents).toContain("onCommand:bird2-lsp.showStatus");
    expect(activationEvents).toContain(
      "onCommand:bird2-lsp.validateActiveDocument",
    );
    expect(activationEvents).toContain(
      "onCommand:bird2-lsp.formatActiveDocument",
    );
  });

  it("preserves broad .conf language association and activation", async () => {
    const manifest = await readExtensionManifest();
    const activationEvents = (manifest.activationEvents as string[]) ?? [];
    const contributes = manifest.contributes as
      | {
          languages?: Array<{
            id?: string;
            extensions?: string[];
            filenames?: string[];
          }>;
        }
      | undefined;
    const birdLanguage = contributes?.languages?.find(
      (language) => language.id === "bird2",
    );

    expect(birdLanguage?.extensions).toContain(".conf");
    expect(birdLanguage?.filenames).toEqual(
      expect.arrayContaining(["bird.conf", "bird2.conf"]),
    );
    expect(activationEvents).toContain("onLanguage:bird2");
    expect(activationEvents).toContain("workspaceContains:**/*.conf");
  });
});
