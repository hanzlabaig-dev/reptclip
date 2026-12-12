// SPDX-FileCopyrightText: 2026 Faseeh Zaman F S <effessdev@gmail.com> (github.com/effessdev)
// SPDX-License-Identifier: GPL-3.0-only

/**
 * "Connect AI tool": the guided setup. Desktop apps get their config written
 * for them; ChatGPT, which runs in the cloud, gets walked through a tunnel.
 */

import { execFile } from "child_process";
import * as os from "os";
import * as vscode from "vscode";
import {
  addServerToConfigs,
  findConfigFiles,
  tunnelHost,
  type ClientApp,
} from "../../core/mcp/clientConfig";
import { copyToClipboard } from "../clipboard";

/** What the running server looks like to a client. */
export interface ConnectionInfo {
  url: string;
  token: string;
  bridgePath: string;
}

const settings = () => vscode.workspace.getConfiguration("reptclip.mcp");

const save = (name: string, value: unknown) =>
  settings().update(name, value, vscode.ConfigurationTarget.Global);

function hasNode(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("node", ["--version"], (error) => resolve(!error));
  });
}

async function connectDesktopApp(
  app: ClientApp,
  label: string,
  info: ConnectionInfo,
  copyConfig: () => Promise<void>,
): Promise<void> {
  const offerCopy = async (problem: string) => {
    const copy = "Copy config instead";
    if ((await vscode.window.showWarningMessage(problem, copy)) === copy) {
      await copyConfig();
    }
  };

  // In WSL, SSH or a container the extension cannot see the app's files.
  if (vscode.env.remoteName) {
    return offerCopy(
      `ReptClip: this window is remote, so ${label} has to be set up by hand.`,
    );
  }
  const files = await findConfigFiles(app, {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
  });
  if (files.length === 0) {
    return offerCopy(
      `ReptClip: ${label} was not found. Install it, open it once, then try again.`,
    );
  }
  // Claude Desktop starts the bridge with Node; Cursor talks HTTP itself.
  const usesBridge = app === "claude-desktop";
  if (usesBridge && !(await hasNode())) {
    return offerCopy(
      `ReptClip: ${label} needs Node.js. Install it from nodejs.org, restart VS Code and try again.`,
    );
  }

  const always = "Connect and start automatically";
  const once = "Just connect";
  const choice = await vscode.window.showInformationMessage(
    `Add ReptClip to ${label}?`,
    {
      modal: true,
      detail: `This edits:\n${files.join("\n")}\n\nYour other settings are kept and a backup is made. "Start automatically" turns the MCP server on whenever VS Code opens a folder.`,
    },
    always,
    once,
  );
  if (!choice) {
    return;
  }

  const entry = usesBridge
    ? {
        command: "node",
        args: [info.bridgePath],
        env: { REPTCLIP_MCP_URL: info.url, REPTCLIP_MCP_TOKEN: info.token },
      }
    : { url: info.url, headers: { Authorization: `Bearer ${info.token}` } };
  try {
    await addServerToConfigs(files, entry);
  } catch (err) {
    return offerCopy(
      `ReptClip: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (choice === always) {
    await save("autoStart", true);
  }
  void vscode.window.showInformationMessage(
    `ReptClip: done. Quit ${label} completely, open it again, and ask it to "list my project files with reptclip".`,
  );
}

async function connectChatGpt(info: ConnectionInfo): Promise<void> {
  const proceed = "Continue";
  const choice = await vscode.window.showWarningMessage(
    "Connect ChatGPT?",
    {
      modal: true,
      detail:
        "ChatGPT runs on the internet, so your project has to be reachable from there through a tunnel. Anyone who gets the link can use it, so keep it private and stop the tunnel when you finish.\n\nYou need cloudflared installed. On Windows: winget install Cloudflare.cloudflared",
    },
    proceed,
  );
  if (choice !== proceed) {
    return;
  }

  // Typed but not run: publishing to the internet stays the user's action.
  const terminal = vscode.window.createTerminal("ReptClip tunnel");
  terminal.show();
  terminal.sendText(
    `cloudflared tunnel --url ${new URL(info.url).origin}`,
    false,
  );

  const address = await vscode.window.showInputBox({
    title: "Connect ChatGPT",
    prompt:
      "Press Enter in the terminal, then paste the https://….trycloudflare.com address it prints",
    ignoreFocusOut: true,
    validateInput: (value) =>
      !value || tunnelHost(value) ? undefined : "Paste the full https address",
  });
  const host = address ? tunnelHost(address) : undefined;
  if (!host) {
    return;
  }

  const hosts = settings().get<string[]>("allowedHosts", []);
  if (!hosts.includes(host)) {
    // Quick tunnel names change on every run, so drop the old ones.
    await save("allowedHosts", [
      ...hosts.filter((name) => !name.endsWith(".trycloudflare.com")),
      host,
    ]);
  }
  await save("allowTokenInUrl", true);
  await copyToClipboard(`https://${host}/mcp/${info.token}`);

  const open = "Open ChatGPT";
  const next = await vscode.window.showInformationMessage(
    "Server address copied. In ChatGPT: Plugins → Add custom MCP server → paste it as Server URL → Authentication: No authentication → create.",
    open,
  );
  if (next === open) {
    await vscode.env.openExternal(
      vscode.Uri.parse("https://chatgpt.com/plugins"),
    );
  }
}

/** Asks which tool to connect and sets it up. */
export async function connectTool(
  info: ConnectionInfo,
  copyConfig: () => Promise<void>,
): Promise<void> {
  const tools: Record<string, () => Promise<void>> = {
    "Claude Desktop": () =>
      connectDesktopApp("claude-desktop", "Claude Desktop", info, copyConfig),
    Cursor: () => connectDesktopApp("cursor", "Cursor", info, copyConfig),
    "ChatGPT (website)": () => connectChatGpt(info),
    "Another tool (copy config)": copyConfig,
  };
  const picked = await vscode.window.showQuickPick(Object.keys(tools), {
    placeHolder: "Which AI tool do you want to connect?",
  });
  if (picked) {
    await tools[picked]();
  }
}
