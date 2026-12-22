# Pulse MCP Server (`pulse-mcp`)

`pulse-mcp` 是零外部依赖的 **Model Context Protocol (MCP)** Server（stdio JSON-RPC 2.0），让 AI Coding Agent（Claude Code、Cursor、Antigravity 等）能够**自主加载固件、设断点单步、检视寄存器/内存/反汇编/调用栈、注入串口与引脚事件、以及捕获 TFT 彩屏截图**，完成嵌入式开发闭环验证。

## 启动与配置

```bash
cargo build --release -p pulse-mcp
```

在 MCP 客户端配置中注册：

```json
{
  "mcpServers": {
    "pulse": {
      "command": "/path/to/Pulse/target/release/pulse-mcp",
      "args": ["--workspace", "/path/to/your/firmware-project"]
    }
  }
}
```

默认严格限制所有固件、插件与截图路径在 `--workspace` 目录内（防 `..` 与符号链接穿越）；如需访问任意路径，可显式传入 `--allow-any-path`。

## 工具列表（9 个）

| 工具名 | 用途 |
| :--- | :--- |
| `pulse_list_mcus` | 查询内置 MCU 型号（支持 `arch` / `engine` 筛选） |
| `pulse_create_session` | 创建持久仿真会话并加载 `.elf`/`.ihx`/`.hex`/`.bin`（可选 `semihosting`、`rtt`、`tft`、`plugins`） |
| `pulse_close_session` | 关闭并释放仿真会话（最多并发 16 个） |
| `pulse_run` | 运行指定周期上限（默认 1,000,000，硬上限 50,000,000），遇断点/Fault/Semihost 退出/死循环即停 |
| `pulse_debug_step` | 指令级或 C 源码级单步（`ins` / `into` / `over` / `out`） |
| `pulse_set_breakpoint` | 按地址或 `file:line` 设置/清除断点 |
| `pulse_inspect` | 检视 `regs` / `mem` / `disasm` / `stack` / `locals` / `globals` |
| `pulse_inject` | 注入 UART RX 文本、引脚电平/模拟 mV 或总线外设参数 |
| `pulse_capture_tft` | 将虚拟 TFT 帧缓冲导出为工作区内的 P6 PPM 图像 |
