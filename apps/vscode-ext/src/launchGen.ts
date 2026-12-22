import * as path from "path";
import type { DiscoveredProject } from "./discovery";

export interface GeneratedDebugConfigs {
  launchJson: string;
  tasksJson: string;
}

export function generateCortexDebugConfigs(
  project: DiscoveredProject,
  cliPath = "pulse-cli",
  port = 3333,
): GeneratedDebugConfigs {
  const relFw = project.firmwarePath
    ? `\${workspaceFolder}/${path.relative(project.root, project.firmwarePath).replace(/\\/g, "/")}`
    : "${workspaceFolder}/build/firmware.elf";
  const taskLabel = `pulse: start gdb (${project.mcuModel})`;

  const launch = {
    version: "0.2.0",
    configurations: [
      {
        name: `Pulse GDB (${project.mcuModel})`,
        type: "cortex-debug",
        request: "attach",
        servertype: "external",
        gdbTarget: `127.0.0.1:${port}`,
        executable: relFw,
        preLaunchTask: taskLabel,
        postRestartCommands: ["monitor reset halt"],
        runToEntryPoint: "main",
      },
    ],
  };

  const tasks = {
    version: "2.0.0",
    tasks: [
      {
        label: taskLabel,
        type: "shell",
        command: `${cliPath} gdb ${relFw} --mcu ${project.mcuModel} --port ${port} --uart-stdout --once`,
        isBackground: true,
        problemMatcher: {
          pattern: [
            {
              regexp: "^$",
              file: 1,
              location: 2,
              message: 3,
            },
          ],
          background: {
            activeOnStart: true,
            beginsPattern: "Pulse GDB RSP server",
            endsPattern: "listening on",
          },
        },
      },
    ],
  };

  return {
    launchJson: JSON.stringify(launch, null, 2) + "\n",
    tasksJson: JSON.stringify(tasks, null, 2) + "\n",
  };
}
