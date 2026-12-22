import * as fs from "fs";
import * as path from "path";

export type ProjectKind =
  | "platformio"
  | "embedded-rust"
  | "cubemx"
  | "cmake"
  | "keil"
  | "pulse-board"
  | "wokwi"
  | "unknown";

export interface DiscoveredProject {
  root: string;
  kind: ProjectKind;
  mcuModel: string;
  firmwarePath: string | null;
  boardConfigPath: string | null;
  iocPath: string | null;
}

function readSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return "";
  }
}

function findFirstMatch(dir: string, predicate: (name: string) => boolean, maxDepth = 3): string | null {
  if (maxDepth < 0) return null;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const ent of entries) {
    if (ent.name === "node_modules" || ent.name === ".git") continue;
    const full = path.join(dir, ent.name);
    if (ent.isFile() && predicate(ent.name)) return full;
  }
  if (maxDepth > 0) {
    for (const ent of entries) {
      if (!ent.isDirectory()) continue;
      if (ent.name === "node_modules" || ent.name === ".git") continue;
      const hit = findFirstMatch(path.join(dir, ent.name), predicate, maxDepth - 1);
      if (hit) return hit;
    }
  }
  return null;
}

function inferMcuFromText(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes("esp32-c3") || lower.includes("esp32c3") || lower.includes("riscv32imc")) {
    return "esp32-c3";
  }
  if (lower.includes("stm32f4") || lower.includes("f407") || lower.includes("thumbv7em")) {
    return "stm32f407zet6";
  }
  if (lower.includes("stm32f1") || lower.includes("bluepill") || lower.includes("f103") || lower.includes("thumbv7m")) {
    return "stm32f103c8t6";
  }
  if (lower.includes("stm32f0") || lower.includes("f030") || lower.includes("thumbv6m")) {
    return "stm32f030";
  }
  if (lower.includes("stc89c52") || lower.includes("at89s52") || lower.includes("c51") || lower.includes("mcs51")) {
    return "stc89c52rc";
  }
  return null;
}

function findFirmwareArtifact(root: string): string | null {
  const searchDirs = [
    path.join(root, ".pio", "build"),
    path.join(root, "target"),
    path.join(root, "build"),
    path.join(root, "Objects"),
    root,
  ];
  for (const dir of searchDirs) {
    const elf = findFirstMatch(dir, (n) => n.toLowerCase().endsWith(".elf"), 4);
    if (elf) return elf;
  }
  for (const dir of searchDirs) {
    const hex = findFirstMatch(
      dir,
      (n) => {
        const l = n.toLowerCase();
        return l.endsWith(".ihx") || l.endsWith(".hex");
      },
      3,
    );
    if (hex) return hex;
  }
  return null;
}

/**
 * 扫描工作区目录，自动识别 PlatformIO / Embedded Rust / STM32CubeMX / CMake / Keil / Pulse / Wokwi 工程。
 */
export function discoverWorkspaceProject(root: string, overrideMcu?: string): DiscoveredProject {
  let kind: ProjectKind = "unknown";
  let detectedMcu: string | null = null;
  let boardConfigPath: string | null = null;
  let iocPath: string | null = null;

  const pioPath = path.join(root, "platformio.ini");
  const cargoPath = path.join(root, "Cargo.toml");
  const cmakePath = path.join(root, "CMakeLists.txt");
  const boardJson = path.join(root, "board.json");
  const diagramJson = path.join(root, "diagram.json");

  if (fs.existsSync(boardJson)) boardConfigPath = boardJson;
  else if (fs.existsSync(diagramJson)) boardConfigPath = diagramJson;

  iocPath = findFirstMatch(root, (n) => n.toLowerCase().endsWith(".ioc"), 1);
  const uvprojxPath = findFirstMatch(root, (n) => n.toLowerCase().endsWith(".uvprojx"), 2);

  if (fs.existsSync(pioPath)) {
    kind = "platformio";
    detectedMcu = inferMcuFromText(readSafe(pioPath));
  } else if (fs.existsSync(cargoPath)) {
    kind = "embedded-rust";
    const cargoText = readSafe(cargoPath);
    const cargoCfg = readSafe(path.join(root, ".cargo", "config.toml"));
    detectedMcu = inferMcuFromText(`${cargoText}\n${cargoCfg}`);
  } else if (iocPath) {
    kind = "cubemx";
    detectedMcu = inferMcuFromText(readSafe(iocPath));
  } else if (fs.existsSync(cmakePath)) {
    kind = "cmake";
    detectedMcu = inferMcuFromText(readSafe(cmakePath));
  } else if (uvprojxPath) {
    kind = "keil";
    detectedMcu = inferMcuFromText(readSafe(uvprojxPath));
  } else if (fs.existsSync(diagramJson)) {
    kind = "wokwi";
    detectedMcu = inferMcuFromText(readSafe(diagramJson));
  } else if (fs.existsSync(boardJson)) {
    kind = "pulse-board";
    detectedMcu = inferMcuFromText(readSafe(boardJson));
  }

  const mcuModel =
    (overrideMcu && overrideMcu.trim()) ||
    detectedMcu ||
    (kind === "keil" ? "stc89c52rc" : "stm32f103c8t6");

  return {
    root,
    kind,
    mcuModel,
    firmwarePath: findFirmwareArtifact(root),
    boardConfigPath,
    iocPath,
  };
}
