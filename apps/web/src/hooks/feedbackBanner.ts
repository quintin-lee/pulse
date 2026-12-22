import type { CpuSnapshot } from "../backend/index";
import type { CompileLogState } from "./useDebuggerState";

export type FeedbackBannerKind = "warning" | "error";

export type FeedbackBannerActionId =
  | "continue"
  | "step"
  | "reset"
  | "open-source"
  | "open-regs"
  | "open-disasm"
  | "open-build-log";

export interface FeedbackBannerAction {
  id: FeedbackBannerActionId;
  label: string;
  primary?: boolean;
}

export interface FeedbackBannerModel {
  key: string;
  kind: FeedbackBannerKind;
  title: string;
  detail: string;
  actions: FeedbackBannerAction[];
}

export interface FeedbackBannerInput {
  running: boolean;
  snapshot: Pick<CpuSnapshot, "status" | "pc"> | null;
  compileLog: Pick<CompileLogState, "ok" | "title" | "text"> | null;
  status: string;
  cdbLoaded: boolean;
}

function formatPc(pc: number): string {
  const width = pc > 0xffff ? 8 : 4;
  return `0x${(pc >>> 0).toString(16).toUpperCase().padStart(width, "0")}`;
}

function firstNonEmptyLine(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  return line ?? "";
}

/** 根据当前仿真/编译状态生成可操作的顶部反馈横幅 */
export function deriveFeedbackBanner({
  running,
  snapshot,
  compileLog,
  status,
  cdbLoaded,
}: FeedbackBannerInput): FeedbackBannerModel | null {
  if (compileLog && !compileLog.ok) {
    const firstError = firstNonEmptyLine(compileLog.text);
    return {
      key: `compile:${compileLog.title}:${compileLog.text}`,
      kind: "error",
      title: "编译失败",
      detail: firstError ? `${compileLog.title} · ${firstError}` : compileLog.title,
      actions: [
        { id: "open-build-log", label: "查看编译日志", primary: true },
        { id: "open-source", label: "定位源码" },
      ],
    };
  }

  if (running) return null;

  if (snapshot?.status === 2) {
    const detail = status.startsWith("错误:")
      ? status.slice(3).trim()
      : `CPU 异常停机 PC=${formatPc(snapshot.pc)}`;
    return {
      key: `fault:${snapshot.pc}`,
      kind: "error",
      title: "硬件异常停机",
      detail,
      actions: [
        { id: "reset", label: "复位重启", primary: true },
        { id: "open-regs", label: "查看寄存器" },
        { id: "open-disasm", label: "查看反汇编" },
      ],
    };
  }

  if (status.startsWith("错误:")) {
    return {
      key: `runtime:${status}`,
      kind: "error",
      title: "运行错误",
      detail: status.slice(3).trim(),
      actions: [
        { id: "reset", label: "复位重启", primary: true },
        { id: "open-disasm", label: "查看反汇编" },
      ],
    };
  }

  if (snapshot?.status === 1) {
    const pcHex = formatPc(snapshot.pc);
    return {
      key: `bp:${snapshot.pc}`,
      kind: "warning",
      title: "断点命中",
      detail: `已暂停于 PC=${pcHex}${
        cdbLoaded
          ? "，可继续运行、单步或定位源码"
          : "，可继续运行、单步或查看反汇编"
      }`,
      actions: [
        { id: "continue", label: "继续运行", primary: true },
        { id: "step", label: "单步" },
        cdbLoaded
          ? { id: "open-source", label: "定位源码" }
          : { id: "open-disasm", label: "查看反汇编" },
      ],
    };
  }

  return null;
}
