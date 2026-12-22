declare module "vscode" {
  export interface Disposable {
    dispose(): void;
  }

  export interface OutputChannel extends Disposable {
    appendLine(value: string): void;
    append(value: string): void;
    show(preserveFocus?: boolean): void;
    clear(): void;
  }

  export interface StatusBarItem extends Disposable {
    text: string;
    tooltip?: string;
    command?: string;
    show(): void;
    hide(): void;
  }

  export interface Webview {
    html: string;
    onDidReceiveMessage(listener: (message: unknown) => void): Disposable;
    postMessage(message: unknown): Thenable<boolean>;
  }

  export interface WebviewPanel extends Disposable {
    webview: Webview;
    onDidDispose(listener: () => void): Disposable;
    reveal(viewColumn?: number): void;
  }

  export interface WorkspaceFolder {
    uri: { fsPath: string };
    name: string;
  }

  export interface WorkspaceConfiguration {
    get<T>(section: string, defaultValue: T): T;
  }

  export interface ExtensionContext {
    subscriptions: Disposable[];
  }

  export const StatusBarAlignment: {
    readonly Left: 1;
    readonly Right: 2;
  };

  export const ViewColumn: {
    readonly One: 1;
    readonly Two: 2;
    readonly Beside: -2;
  };

  export namespace workspace {
    export const workspaceFolders: readonly WorkspaceFolder[] | undefined;
    export function getConfiguration(section?: string): WorkspaceConfiguration;
  }

  export namespace window {
    export function createOutputChannel(name: string): OutputChannel;
    export function createStatusBarItem(alignment?: number, priority?: number): StatusBarItem;
    export function createWebviewPanel(
      viewType: string,
      title: string,
      showOptions: number,
      options?: { enableScripts?: boolean; retainContextWhenHidden?: boolean },
    ): WebviewPanel;
    export function showInformationMessage(message: string): Thenable<string | undefined>;
    export function showWarningMessage(message: string): Thenable<string | undefined>;
    export function showErrorMessage(message: string): Thenable<string | undefined>;
  }

  export namespace commands {
    export function registerCommand(
      command: string,
      callback: (...args: unknown[]) => unknown,
    ): Disposable;
    export function executeCommand(command: string, ...args: unknown[]): Thenable<unknown>;
  }
}

declare module "fs" {
  export interface Dirent {
    name: string;
    isFile(): boolean;
    isDirectory(): boolean;
  }
  export function existsSync(p: string): boolean;
  export function readFileSync(p: string, enc: "utf8"): string;
  export function writeFileSync(p: string, data: string, enc: "utf8"): void;
  export function mkdirSync(p: string, opts?: { recursive?: boolean }): void;
  export function readdirSync(p: string, opts: { withFileTypes: true }): Dirent[];
}

declare module "path" {
  export function join(...parts: string[]): string;
  export function relative(from: string, to: string): string;
  export function basename(p: string): string;
}

declare module "child_process" {
  export interface StreamLike {
    on(event: "data", cb: (chunk: unknown) => void): void;
  }
  export interface ChildProcess {
    stdout: StreamLike;
    stderr: StreamLike;
    kill(): boolean;
    on(event: "close", cb: (code: number | null) => void): void;
  }
  export function spawn(
    command: string,
    args: readonly string[],
    options?: { cwd?: string },
  ): ChildProcess;
}
