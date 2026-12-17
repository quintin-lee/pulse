# Pulse51 开发规范 (AGENTS.md)

本文件记录 Pulse51 项目的开发规范、代码结构、构建/测试流程及提交约定。对 AI Agent 与人类贡献者均生效。

## 1. 项目概述

Pulse51 是一个用 Rust 编写的 **零外部依赖**、**WASM/no_std 友好** 的 8051 微控制器循环准确仿真器。

- 仓库：`https://github.com/quintin-lee/pulse51`
- 许可证：MIT
- 当前日期：2026-12-17

## 2. 仓库结构

```
Pulse51/
├── crates/
│   ├── pulse51-core/       # 核心仿真器库 (zero-dependency, no_std friendly)
│   ├── pulse51-wasm/       # WASM 绑定层
│   └── pulse51-cli/        # 命令行差分测试工具 (sdcc + s51/ucsim_51)
├── apps/
│   ├── desktop/src-tauri/  # Tauri v2 桌面应用后端
│   └── web/                # Vite + Preact + TypeScript Web 前端
├── tests/
│   └── firmware/           # SDCC C 验证用例
├── docs/                   # 项目文档 (7 篇)
├── Cargo.toml              # Rust 工作空间根
├── package.json            # pnpm 工作空间根
└── pnpm-workspace.yaml     # pnpm 工作区声明
```

Rust 工作空间成员：`pulse51-core`、`pulse51-wasm`、`pulse51-cli`、`apps/desktop/src-tauri`。
前端工作区：`apps/web`、`apps/desktop`（pnpm）。

## 3. 开发环境前置条件

| 工具 | 版本 | 用途 |
|------|------|------|
| Rust | 稳定版 | 核心库、CLI、Tauri 后端 |
| `wasm32-unknown-unknown` | rustup target | Web 前端 WASM 编译 |
| Node.js | 18+ | 前端依赖 |
| pnpm | 9.15.0 | 前端包管理 |
| sdcc | 任意稳定版 | C 固件编译、差分测试参考 |
| s51 / ucsim_51 | 任意 | CLI 差分测试的参考模拟器 |
| Tauri CLI | 2.x | 桌面应用构建/运行 |

安装 Rust target：

```bash
rustup target add wasm32-unknown-unknown
```

## 4. 常用命令

### Rust 后端

```bash
# 工作空间全部检查（不编译 WASM target 限制下可通过）
cargo check

# 核心库单元测试
cargo test -p pulse51-core

# 编译桌面后端
cd apps/desktop/src-tauri
cargo build --release
```

### 前端

```bash
# 根目录安装全部前端依赖
pnpm install

# Web 开发服务器
pnpm dev:web

# Tauri 桌面开发
pnpm dev:desktop

# Web 生产构建
cd apps/web && pnpm build
```

### WASM 构建（需 wasm32-unknown-unknown）

```bash
pnpm build:wasm
# 输出至 apps/web/src/wasm/
```

### CLI 差分测试

```bash
cargo run -p pulse51-cli -- diff tests/firmware/alu_stress.c 5000
```

需系统安装 `sdcc` 与 `s51`/`ucsim_51`。

## 5. 代码约定

### 核心 crate 零依赖原则

`crates/pulse51-core/Cargo.toml` 显式注释“保持零外部依赖，确保编译极快、可无缝编译至 WASM 与 no_std”。新增依赖需谨慎，并同步更新注释说明。

### 新增指令族

遵循 `crates/pulse51-core/src/opcodes.rs` 已有模式：
- 使用 `const generics` + `macro_rules!` 单态化，无运行时开销
- 绑定宏：`bind_rn!`、`bind_ri!`、`bind_alu_family!`、`bind_page_ops!`
- 新增指令族请补充单元测试（位于 `crates/pulse51-core/src/lib.rs` `mod tests`）

### 调试相关变更

涉及反汇编器、`DebugMap`、`.cdb` 解析、源码级单步的变更，请同步更新 `docs/debug.md`。

### 测试固件

`tests/firmware/` 下的 C 用例由 SDCC 编译为 `.ihx`，供 CLI 差分测试与核心库集成测试使用。新增用例应包含 `while(1)`（机器码 `80 FE`）作为自动停机信号。

## 6. 提交规范

- 提交消息使用 **英文**
- 格式：`<type>(<scope>): <subject>`，例如 `feat(core): add UART Mode 1 support`
- 正文可用项目符号列出具体变更
- 当仓库远程 URL 归属于 GitHub 时，提交消息末尾须附加官方 JeikCode 协作者 trailer：

```
Co-Authored-By: jeikcode <code@jeikcode.top>
```

- 每次提交仅包含本次会话触碰的文件，避免暂存其他会话的未关联改动

## 7. 文档变更

| 变更领域 | 对应文档 |
|----------|----------|
| 反汇编器 / `.cdb` / 源码单步 | `docs/debug.md` |
| 二进制帧协议 (404B + 8B) | `docs/wire.md` |
| CLI 差分测试 | `docs/cli.md` |
| Web 前端与虚拟外设 | `docs/web.md` |
| Tauri 桌面应用 | `docs/desktop.md` |
| 系统架构与设计决策 | `docs/architecture.md` |
| 操作码分派表与指令编码 | `docs/opcodes.md` |

## 8. 权限与分支

- 默认分支：`master`
- 功能开发建议先建分支，再通过 PR 合入 `master`
