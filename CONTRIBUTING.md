# Pulse51 贡献指南

欢迎为 Pulse51 贡献代码！本项目是一个核心零外部依赖、WASM/`no_std` 友好的多架构微控制器仿真平台（支持 8051/STC、STM32 Cortex-M、ESP32-C3 与桌面端 QEMU ESP32）。

## 1. 行为准则

请阅读并遵守项目的行为准则。我们致力于营造友好、包容的社区环境。

## 2. 开发环境

请先阅读 [AGENTS.md](AGENTS.md) 中的“开发环境前置条件”章节，安装以下工具：

| 工具 | 用途 |
|------|------|
| Rust 稳定版 | 核心库、CLI、Tauri 后端 |
| `wasm32-unknown-unknown` | Web 前端 WASM 编译 |
| Node.js 18+ / pnpm 9.15.0 | 前端依赖与构建 |
| sdcc | C 固件编译、差分测试参考（可选） |
| s51 / ucsim_51 | CLI 差分测试的参考模拟器（可选） |
| `arm-none-eabi-gcc` | STM32 C 固件编译（可选） |
| `riscv32-esp-elf-gcc` / `riscv32-unknown-elf-gcc` | ESP32-C3 C 固件编译（可选） |
| Tauri CLI 2.x | 桌面应用构建/运行 |

安装 Rust WASM target：

```bash
rustup target add wasm32-unknown-unknown
```

## 3. 常用命令

```bash
# 智能验证 / 全空间检查 / 格式化 / Lint
./scripts/verify.sh
./scripts/check.sh
./scripts/format.sh --check
./scripts/lint.sh

# 核心与前端单元测试
./scripts/test.sh all
cargo test -p pulse51-core

# 前端开发服务器与桌面构建（根目录）
pnpm install
pnpm dev:web
pnpm dev:desktop
./scripts/package.sh desktop --bin-only

# WASM 构建（需 wasm32-unknown-unknown）
./scripts/wasm.sh

# CLI 差分测试（需 sdcc + s51/ucsim_51）
./scripts/diff-test.sh tests/firmware/alu_stress.c 5000
```

## 4. 提交规范

- 提交消息使用 **英文**
- 格式：`<type>(<scope>): <subject>`，例如 `feat(core): add UART Mode 1 support`
- 正文可用项目符号列出具体变更
- 每次提交仅包含本次会话触碰的文件，避免暂存其他会话的未关联改动

## 5. 代码约定

### 核心 crate 零依赖原则

`crates/pulse51-core/Cargo.toml` 显式注释“保持零外部依赖，确保编译极快、可无缝编译至 WASM 与 no_std”。新增依赖需谨慎，并同步更新注释说明。

### 新增指令族

遵循 `crates/pulse-mcs51/src/opcodes.rs` 已有模式：
- 使用 `const generics` + `macro_rules!` 单态化，无运行时开销
- 绑定宏：`bind_rn!`、`bind_ri!`、`bind_alu_family!`、`bind_page_ops!`
- 新增指令族请补充单元测试（位于 `crates/pulse-mcs51/src/lib.rs` `mod tests`）

### 调试相关变更

涉及反汇编器、`DebugMap`、`.cdb` 解析、源码级单步的变更，请同步更新 `docs/debug.md`。

### 测试固件

`tests/firmware/` 下的 C 用例由 SDCC 编译为 `.ihx`，供 CLI 差分测试与核心库集成测试使用。新增用例应包含 `while(1)`（机器码 `80 FE`）作为自动停机信号。

## 6. 差分测试

`pulse51-cli` 将脉冲仿真器与 s51/ucsim_51 参考模拟器逐指令比对。贡献新的固件用例时，请确保：

1. 用例位于 `tests/firmware/`，并包含 `while(1)` 作为自动停机信号
2. 通过 `cargo run -p pulse51-cli -- diff <file>.c <steps>` 验证寄存器与周期完全一致

## 7. 提交流程

1. Fork 仓库并创建功能分支（建议从 `master` 分出）
2. 在功能分支上开发，提交符合规范的消息
3. 运行 `cargo check` 和 `cargo test -p pulse51-core` 确保测试通过
4. 提交 Pull Request 到 `master` 分支
5. 维护者审查后合并

## 8. 文档变更

| 变更领域 | 对应文档 |
|----------|----------|
| 反汇编器 / `.cdb` / ELF DWARF / 调用栈 / GDB RSP | `docs/debug.md` |
| 二进制帧协议（Wire v1 + Wire v2） | `docs/wire.md` |
| CLI 差分测试 / 无头运行 / `mcus` | `docs/cli.md` |
| Web 前端、2D/3D 视图与虚拟外设 | `docs/web.md` |
| Tauri 桌面应用、多工具链与 QEMU 托管 | `docs/desktop.md` |
| 系统架构与设计决策 | `docs/architecture.md` |
| 操作码分派表与指令编码 | `docs/opcodes.md` |
| 示例代码 | `docs/examples.md` |
| 多架构扩展与 ADR 归档 | `docs/multi-arch-design.md` |

感谢您的贡献！
