import { useEffect, useMemo, useState } from "preact/hooks";
import { setProgramBlocksLocked } from "../blocks/treeOps";
import type { BlockProgram } from "../blocks/types";
import {
  buildShareUrl,
  encodeSharePayload,
  renderQrSvg,
  type QrRenderResult,
} from "../board/shareLink";

interface ShareModalProps {
  open: boolean;
  program: BlockProgram;
  boardId: string;
  onClose: () => void;
  onNotify?: (kind: "success" | "info" | "warning" | "error", text: string) => void;
}

export default function ShareModal({
  open,
  program,
  boardId,
  onClose,
  onNotify,
}: ShareModalProps) {
  const [openInKids, setOpenInKids] = useState(true);
  const [lockBlocks, setLockBlocks] = useState(false);
  const [shareUrl, setShareUrl] = useState("");
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);

  const shareProgram = useMemo(
    () => (lockBlocks ? setProgramBlocksLocked(program, true) : program),
    [program, lockBlocks],
  );

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setGenerating(true);
    setCopied(false);
    void encodeSharePayload({
      v: 1,
      boardId,
      mode: openInKids ? "kids" : "pro",
      program: shareProgram,
    })
      .then((token) => {
        if (cancelled) return;
        const base =
          typeof window !== "undefined" ? window.location.href : "https://pulse.local/";
        setShareUrl(buildShareUrl(base, token, openInKids ? "kids" : "pro"));
      })
      .finally(() => {
        if (!cancelled) setGenerating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, boardId, openInKids, shareProgram]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const qrResult: QrRenderResult | null = useMemo(() => {
    if (!open || !shareUrl) return null;
    return renderQrSvg(shareUrl, 212);
  }, [open, shareUrl]);

  if (!open) return null;

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      onNotify?.("success", "已复制作品分享链接");
    } catch {
      onNotify?.("warning", "自动复制失败，请手动选中文本框复制");
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="分享作品"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card share-modal-card">
        <div className="modal-header">
          <h3>分享作品 / 生成作业链接</h3>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭
          </button>
        </div>

        <div className="share-modal-body">
          <div className="share-options">
            <label className="share-opt-row">
              <input
                type="checkbox"
                checked={openInKids}
                onChange={(e) => setOpenInKids((e.currentTarget as HTMLInputElement).checked)}
              />
              <span>打开链接时自动进入教学精简模式</span>
            </label>
            <label className="share-opt-row">
              <input
                type="checkbox"
                checked={lockBlocks}
                onChange={(e) => setLockBlocks((e.currentTarget as HTMLInputElement).checked)}
              />
              <span>锁定现有积木（给学生发填空题骨架，禁止删除或移出）</span>
            </label>
          </div>

          <div className="share-qr-box">
            {generating ? (
              <div className="share-qr-placeholder">正在生成二维码…</div>
            ) : qrResult?.ok ? (
              <>
                <div
                  className="share-qr-svg"
                  // SVG 由本地纯函数 renderQrSvg 生成（仅包含数字坐标的 <rect>/<path>）
                  dangerouslySetInnerHTML={{ __html: qrResult.svg }}
                />
                <span className="share-qr-meta">
                  离线二维码 · 版本 V{qrResult.version} · {shareUrl.length} 字符
                </span>
              </>
            ) : (
              <div className="share-qr-placeholder warn">
                {qrResult?.reason ?? "暂无法生成二维码"}
              </div>
            )}
          </div>

          <div className="share-link-row">
            <input
              type="text"
              className="share-link-input"
              readOnly
              value={shareUrl}
              onFocus={(e) => (e.currentTarget as HTMLInputElement).select()}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={!shareUrl || generating}
              onClick={() => void handleCopy()}
            >
              {copied ? "已复制" : "复制链接"}
            </button>
          </div>
          <p className="share-hint">
            提示：链接与二维码完全在本地生成，不上传任何服务器。若作品积木较多超出二维码容量，仍可复制链接或导出 .pulseblocks.json。
          </p>
        </div>
      </div>
    </div>
  );
}
