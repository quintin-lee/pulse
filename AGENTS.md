# Pulse51 AGENTS.md

Pulse51 是 Rust 编写的**零外部依赖**、**WASM/`no_std` 友好**的 8051 循环准确仿真器。

## 工作区结构

- **Rust**: `crates/pulse-core`（多架构公共抽象）、`crates/pulse-mcs51`（8051 内核）、`crates/pulse-arm-cm`（STM32 Cortex-M0/M3）、`crates/pulse-riscv`（ESP32-C3 RV32IMC）、`crates/pulse-debug`（ELF/DWARF）、`crates/pulse-qemu-bridge`（QEMU 桥接）、`crates/pulse51-core`（统一门面）、`crates/pulse51-wasm`（WASM 绑定）、`crates/pulse51-cli`（多架构 CLI 与差分测试）、`apps/desktop/src-tauri`（Tauri v2 后端）
- **pnpm**: `apps/web`（Vite + Preact + TS + Vitest）、`apps/desktop`
- **其他**: `tests/firmware/`（SDCC C 验证用例）、`examples/`（多架构示例固件）、`docs/`（项目文档）

## 常用命令

```bash
cargo check                                                       # Rust 工作空间检查
cargo test -p pulse51-core                                        # 核心库单元测试
pnpm test:web                                                     # Web 前端 Vitest 单元测试
pnpm build:wasm                                                   # 构建 WASM 至 apps/web/src/wasm/（需 wasm32-unknown-unknown）
pnpm dev:web                                                      # Web 开发；生产构建：pnpm --filter @pulse51/web build
pnpm dev:desktop                                                  # Tauri 桌面开发；生产打包：pnpm build:desktop（手动 cargo build --release -p pulse51-desktop --features custom-protocol 前须先执行 pnpm --filter @pulse51/desktop build）
cargo run -p pulse51-cli -- diff tests/firmware/alu_stress.c 5000 # 差分测试（需 sdcc + s51/ucsim_51）
```

## 开发约定

- **零依赖原则**：`crates/pulse51-core` 保持零外部依赖（`no_std`/WASM 友好）；新增依赖须谨慎并同步更新 `Cargo.toml` 注释。
- **新增指令族**：遵循 `crates/pulse51-core/src/opcodes.rs` 的 `const generics` + `macro_rules!` 单态化模式（`bind_rn!`、`bind_ri!`、`bind_alu_family!`、`bind_page_ops!`），并在 `crates/pulse51-core/src/lib.rs` 的 `mod tests` 补充单元测试。
- **测试固件**：`tests/firmware/` 下的 SDCC C 用例编译为 `.ihx`，须包含 `while(1)`（机器码 `80 FE`）作为自动停机信号。

## 文档同步

改动对应领域时同步更新 `docs/`：
- 反汇编器 / `DebugMap` / `.cdb` / 源码单步 → `docs/debug.md`
- 二进制帧协议（404B + 8B） → `docs/wire.md`
- 操作码分派表与指令编码 → `docs/opcodes.md`
- 系统架构与设计决策 → `docs/architecture.md`
- CLI 差分测试 → `docs/cli.md`
- Web 前端与虚拟外设 → `docs/web.md`
- Tauri 桌面应用 → `docs/desktop.md`
- 示例代码 → `docs/examples.md`
- 多架构扩展（STM32 / ESP32 / QEMU 桥接） → `docs/multi-arch-design.md`

## Git 与提交规范

- 默认分支 `master`，功能开发建议建分支通过 PR 合入。
- 提交信息使用**英文** Conventional Commits：`<type>(<scope>): <subject>`（如 `feat(core): add UART Mode 1 support`），正文可用项目符号说明变更。
- 远程仓库为 GitHub 时，提交末尾附加：`Co-Authored-By: jeikcode <code@jeikcode.top>`。
- 仅暂存本次会话触碰的文件，不混入未关联改动。

## 构建脚本（`scripts/`）

`scripts/run.sh` 是唯一的入口，支持静默与详细两种输出模式。Agent 调用一律使用静默模式，减少 token 消耗。

### 快速命令

| 脚本 | 等价命令 |
|------|---------|
| `./scripts/check.sh` | `cargo check + clippy + fmt --check + tsc --noEmit` |
| `./scripts/test.sh [args]` | `cargo test --workspace [args]` |
| `./scripts/build.sh` | `cargo build --release --workspace` |
| `./scripts/diff-test.sh [file] [steps]` | `cargo run -p pulse51-cli -- diff <file> <steps>` |
| `./scripts/package.sh [web\|desktop]` | 构建前端/桌面打包产物 |
| `./scripts/format.sh` | `pnpm format`（`cargo fmt --all`） |

### 静默模式（Agent 约定）

```bash
PULSE_SILENT=1 ./scripts/check.sh    # 成功仅输出 "OK"，失败输出最后 40 行日志
PULSE_SILENT=0 ./scripts/test.sh     # 正常输出全部 cargo/pnpm 日志
```

- 成功：stdout 仅一行 `OK`，exit 0
- 失败：stderr 输出 `FAIL: <command>` 及最后 40 行日志，exit 非零
- Agent 调用约定：**先 `PULSE_SILENT=1 ./scripts/check.sh`**（快、无输出）；仅在 check 通过且需要全量验证时再 `PULSE_SILENT=1 ./scripts/test.sh`
