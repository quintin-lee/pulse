import { useCallback, useEffect, useState } from "preact/hooks";
import type {
  DesktopToolchainBackend,
  QemuDownloadManifest,
  QemuDownloadProgress,
  QemuRuntimeBackend,
  QemuRuntimeStatus,
} from "../backend/index";

export type QemuRuntimeBackendLike = QemuRuntimeBackend &
  Pick<DesktopToolchainBackend, "pickFile">;

export interface UseQemuRuntimeOptions {
  enabled: boolean;
  arch?: string;
  isQemuMcu: boolean;
  backend?: QemuRuntimeBackendLike | null;
  fetchManifestAlways?: boolean;
  onNotice?: (message: string) => void;
}

export interface QemuRuntimeController {
  status: QemuRuntimeStatus | null;
  manifest: QemuDownloadManifest | null;
  progress: QemuDownloadProgress | null;
  error: string | null;
  downloading: boolean;
  isRiscvQemu: boolean;
  targetArch: "riscv32" | "xtensa";
  expectedBin: "qemu-system-riscv32" | "qemu-system-xtensa";
  requiredMachine: "esp32c3" | "esp32";
  targetBinPath: string | null | undefined;
  archInstalled: boolean;
  canDownload: boolean;
  refresh: () => Promise<void>;
  download: () => Promise<void>;
  cancel: () => Promise<void>;
  pickBinary: () => Promise<void>;
}

/** 共享 QEMU 运行时探测、manifest 查询、下载/取消与手动路径绑定逻辑 */
export function useQemuRuntime({
  enabled,
  arch,
  isQemuMcu,
  backend,
  fetchManifestAlways = false,
  onNotice,
}: UseQemuRuntimeOptions): QemuRuntimeController {
  const [status, setStatus] = useState<QemuRuntimeStatus | null>(null);
  const [manifest, setManifest] = useState<QemuDownloadManifest | null>(null);
  const [progress, setProgress] = useState<QemuDownloadProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);

  const isRiscvQemu = arch === "riscv32";
  const targetArch: "riscv32" | "xtensa" = isRiscvQemu ? "riscv32" : "xtensa";
  const expectedBin: "qemu-system-riscv32" | "qemu-system-xtensa" = isRiscvQemu
    ? "qemu-system-riscv32"
    : "qemu-system-xtensa";
  const requiredMachine: "esp32c3" | "esp32" = isRiscvQemu ? "esp32c3" : "esp32";
  const targetBinPath = isRiscvQemu ? status?.riscvPath : status?.xtensaPath;
  const archInstalled = isQemuMcu ? Boolean(targetBinPath) : Boolean(status?.installed);

  const refresh = useCallback(async () => {
    if (!enabled || !backend?.getQemuStatus) return;
    try {
      const st = await backend.getQemuStatus();
      setStatus(st);
    } catch {
      // 忽略探测异常，避免阻断弹窗或面板渲染
    }
  }, [enabled, backend]);

  useEffect(() => {
    if (!enabled || !backend?.getQemuStatus) return;
    let cancelled = false;
    backend
      .getQemuStatus()
      .then((st) => {
        if (!cancelled) setStatus(st);
      })
      .catch(() => {
        // 忽略探测异常，避免阻断弹窗或面板渲染
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, backend]);

  useEffect(() => {
    const shouldFetchManifest =
      enabled && Boolean(backend?.getQemuManifest) && (fetchManifestAlways || isQemuMcu);
    if (!shouldFetchManifest || !backend?.getQemuManifest) {
      setManifest(null);
      return;
    }
    let cancelled = false;
    setError(null);
    backend
      .getQemuManifest(targetArch)
      .then((m) => {
        if (!cancelled) setManifest(m);
      })
      .catch(() => {
        if (!cancelled) setManifest(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, fetchManifestAlways, isQemuMcu, targetArch, backend]);

  const download = useCallback(async () => {
    if (!backend?.downloadQemuRuntime || downloading) return;
    setDownloading(true);
    setError(null);
    onNotice?.("");
    setProgress({
      stage: "preparing",
      downloadedBytes: 0,
      totalBytes: null,
      percent: 0,
      message: `正在准备下载 ${expectedBin}…`,
    });
    try {
      const st = await backend.downloadQemuRuntime((p) => setProgress(p), targetArch);
      setStatus(st);
      const installedPath = st.riscvPath ?? st.xtensaPath ?? st.managedBinDir ?? "";
      onNotice?.(`QEMU 运行时已安装就绪: ${installedPath}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotice?.(msg);
    } finally {
      setDownloading(false);
    }
  }, [backend, downloading, expectedBin, onNotice, targetArch]);

  const cancel = useCallback(async () => {
    if (!backend?.cancelQemuDownload) return;
    try {
      await backend.cancelQemuDownload();
    } catch {
      // ignore
    }
  }, [backend]);

  const pickBinary = useCallback(async () => {
    if (!backend?.pickFile || !backend?.setQemuPath) return;
    const picked = await backend.pickFile(`选择 ${expectedBin} 可执行文件`, "QEMU", ["exe", "*"]);
    if (!picked) return;
    try {
      const st = await backend.setQemuPath(picked);
      setStatus(st);
      setError(null);
      onNotice?.(`已绑定 QEMU 运行时: ${picked}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      onNotice?.(msg);
    }
  }, [backend, expectedBin, onNotice]);

  return {
    status,
    manifest,
    progress,
    error,
    downloading,
    isRiscvQemu,
    targetArch,
    expectedBin,
    requiredMachine,
    targetBinPath,
    archInstalled,
    canDownload: Boolean(backend?.downloadQemuRuntime && manifest?.supported),
    refresh,
    download,
    cancel,
    pickBinary,
  };
}
