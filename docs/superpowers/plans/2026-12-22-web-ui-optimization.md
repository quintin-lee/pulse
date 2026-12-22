# Web UI Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement the approved 15-point Web/Tauri workbench UI optimization list, one commit per item.

**Architecture:** Keep pure logic in tested `hooks/*` helpers/components; integrate through `App.tsx`, toolbar/right-pane/drawer/status components, CSS tokens, and docs. Preserve existing E2E selectors/copy.

**Tech Stack:** Preact + TypeScript + Vitest + Playwright, plain CSS.

**Spec:** Approved in-chat recommendation list (P0 1–6, P1 7–11, P2 12–15).

## Global Constraints
- One independent English Conventional Commit per numbered item; stage only files touched.
- Body text ≥12px, key values 12–13px; dark-theme `--text-muted` brightened.
- Existing E2E-required text/selectors remain intact (运行/暂停/单步/复位, 教学模式/切回专家模式/大字号, 闯关课, 编辑板卡, status bar, right-tab labels, 内存查看器 in `.pane-right`, lesson dialog 8 cards, etc.).
- Tests written/failing before production changes wherever behavior is testable; run `pnpm test:web` and build at the end; sync `docs/web.md` / `docs/classroom.md`.

## Review Focus
- Narrow viewport (1024px) block controls must not wrap per-character; labels remain visible.
- Empty firmware first load: drawer collapses; explicit drawer tab click expands it.
- ARM tab set (up to 8 tabs) reachable by Alt+N and palette; hidden tabs not reachable.
- Modal focus restored on close; Esc/backdrop still close; existing XPath depth for plugins modal preserved.
- Notification history retains dismissed toasts and exposes unread/clear actions.

### Tasks (All Completed)
1. [x] P0 toolbar hierarchy: single primary run/pause CTA, secondary Step/Reset.
2. [x] P0 narrow toolbar overflow: labeled 更多 menu at narrow widths; aria-label/shortcut hints on icon-only buttons.
3. [x] P0 auto-collapse empty bottom drawer + board-matched empty-stage quick-start card; expand drawer on firmware load/tab click.
4. [x] P0 typography: raise small fonts, brighten muted text, expert-mode large-font toggle.
5. [x] P0 1024px block editor wrapping: min-width/flex-wrap fixes.
6. [x] P0 dynamic Alt+1..N tab mapping shared by right pane/palette/footer/help.
7. [x] P1 split 寄存器/内存 tabs + collapsible sections, SFR bitfield decoder collapsed by default.
8. [x] P1 focus mode (privacy/space): hide right pane + bottom drawer via shortcut/button; fit zoom max >200%.
9. [x] P1 actionable feedback banners (breakpoint/fault/compile fail) + notification center history (with click-outside close and retained action buttons).
10. [x] P1 command palette visibility in toolbar; `?` opens shortcut cheat sheet; disabled availability shown clearly.
11. [x] P1 accessibility: modal focus trap/restore/ARIA, reduced motion, keyboard split handles, tablist roles/keyboard.
12. [x] P2 classroom workflow: top lesson step bar, fixed bottom action bar, block result highlighting, low-freq 更多 menu, inline draft rename, safe clear with undo.
13. [x] P2 tablet/small-screen dual-view toggle (canvas vs blocks/panel) under 900px.
14. [x] P2 canvas right-click context menu (view peripheral/locate pin/inject level when paused), bidirectional locating, fullscreen board.
15. [x] P2 design token consolidation in StatusBar/App/DarkSelect/panels; consistent dark/light themes; docs and verification.
