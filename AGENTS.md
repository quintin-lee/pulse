# Pulse AGENTS.md

Pulse 是 Rust 编写的**核心零外部依赖**、**WASM 友好**的多架构微控制器仿真平台（8051/STC、STM32 Cortex-M0/M3/M4F、ESP32-C3 RV32IMC 及桌面端 QEMU ESP32/S3）。

## 工作区结构

- **Rust**: `crates/pulse-core`（多架构公共抽象）、`crates/pulse-mcs51`（8051/8052/STC89/90/12/15/8 内核）、`crates/pulse-arm-cm`（STM32 Cortex-M0/M3/M4F，含 FPv4-SP FPU + LSPACT）、`crates/pulse-riscv`（ESP32-C3 RV32IMC）、`crates/pulse-debug`（ELF/DWARF 与调用栈/局部变量）、`crates/pulse-qemu-bridge`（QEMU 桥接与下载管理）、`crates/pulse-sim`（统一门面）、`crates/pulse-gdb`（零依赖 GDB RSP Server）、`crates/pulse-mcp`（零依赖 MCP Server）、`crates/pulse-wasm`（WASM 绑定）、`crates/pulse-cli`（多架构 CLI 与差分测试）、`apps/desktop/src-tauri`（Tauri v2 后端）
- **pnpm**: `apps/web`（Vite + Preact + TS + Vitest）、`apps/desktop`
- **其他**: `tests/firmware/`（SDCC C 验证用例）、`examples/`（多架构示例固件）、`docs/`（项目文档）

## 常用命令

```bash
cargo check                                                       # Rust 工作空间检查
cargo test -p pulse-sim                                        # 核心库单元测试
pnpm test:web                                                     # Web 前端 Vitest 单元测试
pnpm test:e2e                                                     # Web Playwright E2E 测试（需已构建 apps/web/src/wasm/）
pnpm build:wasm                                                   # 构建 WASM 至 apps/web/src/wasm/（需 wasm32-unknown-unknown）
pnpm dev:web                                                      # Web 开发；生产构建：pnpm --filter @pulse/web build
pnpm dev:desktop                                                  # Tauri 桌面开发；生产打包：pnpm build:desktop（手动 cargo build --release -p pulse-desktop --features custom-protocol 前须先执行 pnpm --filter @pulse/desktop build）
cargo run -p pulse-cli -- diff tests/firmware/alu_stress.c 5000 # 差分测试（需 sdcc + s51/ucsim_51）
```

## 开发约定

- **零依赖原则**：`crates/pulse-sim` 保持零外部依赖（WASM 友好，使用 Rust `std`）；新增依赖须谨慎并同步更新 `Cargo.toml` 注释。
- **新增指令族**：遵循 `crates/pulse-mcs51/src/opcodes.rs` 的 `const generics` + `macro_rules!` 单态化模式（`bind_rn!`、`bind_ri!`、`bind_alu_family!`、`bind_page_ops!`），并在 `crates/pulse-mcs51/src/lib.rs` 的 `mod tests` 补充单元测试。
- **测试固件**：`tests/firmware/` 下的 SDCC C 用例编译为 `.ihx`，须包含 `while(1)`（机器码 `80 FE`）作为自动停机信号。

## 文档同步

改动对应领域时同步更新 `docs/`：
- 反汇编器 / `DebugMap` / `.cdb` / 源码单步 → `docs/debug.md`
- 二进制帧协议（Wire v1 404B+8B 与 Wire v2 `"P2"`） → `docs/wire.md`
- 操作码分派表与指令编码 → `docs/opcodes.md`
- 系统架构与设计决策 → `docs/architecture.md`
- CLI 差分测试 / 多架构运行 / `mcus` 查询 / `debug` 交互式调试器 / `gdb` RSP Server → `docs/cli.md`
- 生态融合（VS Code / PlatformIO / Embedded Rust / Semihosting / RTT / VCD / CI） → `docs/ecosystem.md`
- AI Agent MCP Server (`pulse-mcp`) → `docs/mcp.md`
- Web 前端、图形化积木与虚拟外设 → `docs/web.md`
- 少儿编程课堂、互动闯关课与分享链接 → `docs/classroom.md`
- Tauri 桌面应用 → `docs/desktop.md`
- 示例代码 → `docs/examples.md`
- 多架构扩展（STM32 / ESP32 / QEMU 桥接） → `docs/multi-arch-design.md`
- 插件式外设系统（C-ABI v1 / 声明式 JSON / Web ESM） → `docs/plugins.md`
- 型号真实性与兼容性矩阵（真实 / 近似 / 项目扩展 / 未建模） → `docs/compatibility.md`

## Git 与提交规范

- 默认分支 `master`，功能开发建议建分支通过 PR 合入。
- 提交信息使用**英文** Conventional Commits：`<type>(<scope>): <subject>`（如 `feat(core): add UART Mode 1 support`），正文可用项目符号说明变更。
- 仅暂存本次会话触碰的文件，不混入未关联改动。

## 构建脚本（`scripts/`）

`scripts/run.sh` 是唯一的入口，默认启用低噪声静默模式（`PULSE_SILENT=1`），专为 Agent 编码大幅减少冗余输出与 token 消耗；设 `PULSE_SILENT=0` 可切回完整原始日志。

### 快速命令

| 脚本 | 等价命令 / 能力 |
|------|----------------|
| `./scripts/verify.sh [--fix] [--full] [--changed]` | 按 Git 改动范围智能执行 `fmt` + `clippy`/`tsc` + 对应 crate / Web 测试（默认兜底跑 `check.sh`） |
| `./scripts/check.sh [--rust\|--web\|--fast] [cargo args...]` | `cargo check` + `clippy`（`--fast` 跳过）+ `fmt --check` + `tsc --noEmit`（传 `-p <crate>` 自动聚焦单 crate） |
| `./scripts/lint.sh [--rust\|--web] [cargo args...]` | `cargo clippy -- -D warnings` + `tsc --noEmit` |
| `./scripts/test.sh [rust\|web\|e2e\|all] [args...]` | 运行 Rust（支持 `-p <crate>`，不再强加 `--workspace`）、Web Vitest 或 Playwright E2E 测试 |
| `./scripts/e2e.sh [playwright args...]` | 运行 Playwright Web E2E 测试（设 `PW_SERVER_MODE=preview` 测生产包） |
| `./scripts/coverage.sh [--no-gate\|--kernel] [tarpaulin args...]` | 运行 `cargo-tarpaulin` 生成覆盖率报告并校验 `tarpaulin.toml` 门禁（`--kernel` 改用 `tarpaulin-kernel.toml` 指令路径门禁） |
| `./scripts/build.sh [--debug\|--release] [cargo args...]` | 构建工作空间或指定 crate（默认 `--release`） |
| `./scripts/format.sh [--check]` | `cargo fmt --all`（传 `--check` 仅检查不修改） |
| `./scripts/wasm.sh [args...]` | 构建 `pulse-wasm` 至 `apps/web/src/wasm/` |
| `./scripts/diff-test.sh [file] [steps]` | `cargo run -p pulse-cli -- diff <file> <steps>` |
| `./scripts/package.sh [web\|desktop] [--bin-only\|<tauri build args>]` | 构建前端 / 桌面完整安装包或 `--bin-only` 发布二进制 |

### 低噪声模式与 Agent 工作流

- **静默摘要**：成功仅输出带计数的单行摘要（如 `OK test:rust (27 passed, 1.8s)`、`OK test:web (7 files, 23 passed, 1.1s)`）；Cargo 诊断默认注入 `--message-format=short` 并关闭颜色/进度条。
- **失败过滤与按需看全日志**：任意步骤即刻中止（fail-fast），过滤 `Compiling`/`Fresh`/`Running` 等编译噪声后最多输出 `PULSE_MAX_LINES`（默认 `40`）行到 stderr，并在结尾附上 `full log: /tmp/pulse-agent-logs/...` 供必要时排查。
- **推荐 Agent 调用节奏**：
  1. 编码迭代期：`./scripts/format.sh` → `./scripts/check.sh --fast -p <crate>` → `./scripts/test.sh -p <crate> --lib`
  2. 提交前按改动范围快速回归：`./scripts/verify.sh`（或 `./scripts/verify.sh --fix`）
  3. 全量验证或发布前：`./scripts/verify.sh --full`（或 `./scripts/check.sh` + `./scripts/test.sh`）
  4. 调回完整输出排障：`PULSE_SILENT=0 ./scripts/test.sh -p <crate>`
