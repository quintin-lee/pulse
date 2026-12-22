import { spawn, type ChildProcess } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { discoverWorkspaceProject, type DiscoveredProject } from "./discovery";
import { generateCortexDebugConfigs } from "./launchGen";

let gdbProc: ChildProcess | null = null;
let boardPanel: vscode.WebviewPanel | null = null;

function getActiveProject(): DiscoveredProject | null {
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return null;
  const cfg = vscode.workspace.getConfiguration("pulse");
  const overrideMcu = cfg.get<string>("defaultMcu", "");
  return discoverWorkspaceProject(folder.uri.fsPath, overrideMcu);
}

function buildPanelHtml(project: DiscoveredProject | null, gdbRunning: boolean, port: number): string {
  const mcu = project?.mcuModel ?? "unknown";
  const kind = project?.kind ?? "none";
  const fw = project?.firmwarePath ? path.basename(project.firmwarePath) : "(not found)";
  const board = project?.boardConfigPath ? path.basename(project.boardConfigPath) : "(none)";
  const statusBadge = gdbRunning ? `RUNNING (:${port})` : "STOPPED";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<style>
  body { font-family: var(--vscode-font-family); padding: 16px; color: var(--vscode-foreground); }
  .card { border: 1px solid var(--vscode-panel-border); border-radius: 6px; padding: 12px; margin-bottom: 12px; }
  button { margin-right: 8px; padding: 6px 12px; cursor: pointer; }
  code { background: var(--vscode-textCodeBlock-background); padding: 1px 4px; border-radius: 3px; }
</style>
</head>
<body>
  <h2>Pulse Virtual Board</h2>
  <div class="card">
    <div><strong>Project:</strong> <code>${kind}</code></div>
    <div><strong>MCU:</strong> <code>${mcu}</code></div>
    <div><strong>Firmware:</strong> <code>${fw}</code></div>
    <div><strong>Board Config:</strong> <code>${board}</code></div>
    <div><strong>GDB Server:</strong> <code>${statusBadge}</code></div>
  </div>
  <div>
    <button onclick="vscode.postMessage({ cmd: 'startGdb' })">Start GDB</button>
    <button onclick="vscode.postMessage({ cmd: 'stopGdb' })">Stop GDB</button>
    <button onclick="vscode.postMessage({ cmd: 'runHeadless' })">Run Headless</button>
    <button onclick="vscode.postMessage({ cmd: 'genLaunch' })">Generate launch.json</button>
  </div>
  <script>const vscode = acquireVsCodeApi();</script>
</body>
</html>`;
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Pulse Simulator");
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
  statusBar.command = "pulse.openBoardPanel";

  const refreshStatus = () => {
    const proj = getActiveProject();
    const state = gdbProc ? "GDB:ON" : "Sim";
    statusBar.text = proj ? `$(circuit-board) Pulse [${proj.mcuModel}] (${state})` : "$(circuit-board) Pulse";
    statusBar.tooltip = proj
      ? `Pulse (${proj.kind}) · ${proj.firmwarePath ?? "no firmware found"}`
      : "Open Pulse Virtual Board Panel";
    statusBar.show();
    if (boardPanel) {
      const port = vscode.workspace.getConfiguration("pulse").get<number>("gdbPort", 3333);
      boardPanel.webview.html = buildPanelHtml(proj, gdbProc !== null, port);
    }
  };

  const stopGdb = () => {
    if (gdbProc) {
      gdbProc.kill();
      gdbProc = null;
      output.appendLine("[pulse] GDB server stopped.");
      refreshStatus();
    }
  };

  context.subscriptions.push(
    output,
    statusBar,
    vscode.commands.registerCommand("pulse.startGdb", () => {
      const proj = getActiveProject();
      if (!proj?.firmwarePath) {
        void vscode.window.showWarningMessage("Pulse: No .elf/.ihx/.hex firmware found in workspace.");
        return;
      }
      stopGdb();
      const cfg = vscode.workspace.getConfiguration("pulse");
      const cliPath = cfg.get<string>("cliPath", "pulse-cli");
      const port = cfg.get<number>("gdbPort", 3333);
      const args = ["gdb", proj.firmwarePath, "--mcu", proj.mcuModel, "--port", String(port), "--uart-stdout"];
      output.show(true);
      output.appendLine(`[pulse] Starting: ${cliPath} ${args.join(" ")}`);
      const child = spawn(cliPath, args, { cwd: proj.root });
      gdbProc = child;
      child.stdout.on("data", (d) => output.append(String(d)));
      child.stderr.on("data", (d) => output.append(String(d)));
      child.on("close", (code) => {
        output.appendLine(`[pulse] GDB server exited (${code ?? "signal"}).`);
        if (gdbProc === child) {
          gdbProc = null;
          refreshStatus();
        }
      });
      refreshStatus();
    }),
    vscode.commands.registerCommand("pulse.stopGdb", stopGdb),
    vscode.commands.registerCommand("pulse.runHeadless", () => {
      const proj = getActiveProject();
      if (!proj?.firmwarePath) {
        void vscode.window.showWarningMessage("Pulse: No .elf/.ihx/.hex firmware found in workspace.");
        return;
      }
      const cfg = vscode.workspace.getConfiguration("pulse");
      const cliPath = cfg.get<string>("cliPath", "pulse-cli");
      const args = ["run", proj.firmwarePath, "--mcu", proj.mcuModel, "--semihosting", "--fail-on-fault"];
      output.show(true);
      output.appendLine(`[pulse] Running: ${cliPath} ${args.join(" ")}`);
      const child = spawn(cliPath, args, { cwd: proj.root });
      child.stdout.on("data", (d) => output.append(String(d)));
      child.stderr.on("data", (d) => output.append(String(d)));
    }),
    vscode.commands.registerCommand("pulse.generateLaunchConfig", () => {
      const proj = getActiveProject();
      if (!proj) {
        void vscode.window.showErrorMessage("Pulse: Open a workspace folder first.");
        return;
      }
      const cfg = vscode.workspace.getConfiguration("pulse");
      const cliPath = cfg.get<string>("cliPath", "pulse-cli");
      const port = cfg.get<number>("gdbPort", 3333);
      const { launchJson, tasksJson } = generateCortexDebugConfigs(proj, cliPath, port);
      const vscodeDir = path.join(proj.root, ".vscode");
      fs.mkdirSync(vscodeDir, { recursive: true });
      fs.writeFileSync(path.join(vscodeDir, "launch.json"), launchJson, "utf8");
      fs.writeFileSync(path.join(vscodeDir, "tasks.json"), tasksJson, "utf8");
      void vscode.window.showInformationMessage("Pulse: Generated .vscode/launch.json and .vscode/tasks.json");
    }),
    vscode.commands.registerCommand("pulse.openBoardPanel", () => {
      if (boardPanel) {
        boardPanel.reveal(vscode.ViewColumn.Beside);
        refreshStatus();
        return;
      }
      boardPanel = vscode.window.createWebviewPanel(
        "pulseBoardPanel",
        "Pulse Virtual Board",
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true },
      );
      boardPanel.onDidDispose(() => {
        boardPanel = null;
      });
      boardPanel.webview.onDidReceiveMessage((msg) => {
        const cmd = (msg as { cmd?: string } | null)?.cmd;
        if (cmd === "startGdb") void vscode.commands.executeCommand("pulse.startGdb");
        else if (cmd === "stopGdb") void vscode.commands.executeCommand("pulse.stopGdb");
        else if (cmd === "runHeadless") void vscode.commands.executeCommand("pulse.runHeadless");
        else if (cmd === "genLaunch") void vscode.commands.executeCommand("pulse.generateLaunchConfig");
      });
      refreshStatus();
    }),
    { dispose: stopGdb },
  );

  refreshStatus();
}

export function deactivate(): void {
  if (gdbProc) {
    gdbProc.kill();
    gdbProc = null;
  }
}
