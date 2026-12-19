# Pulse Virtual Wi-Fi Shim (`pulse_wifi_shim`)

用于在 **Pulse 桌面端 + Espressif QEMU** 下免修改业务逻辑直接运行 ESP-IDF Wi-Fi + LwIP (HTTP / HTTPS / MQTT) 示例。

## 工作原理

1. 开启 `CONFIG_PULSE_VIRTUAL_WIFI=y` 时，组件接管 `esp_wifi_init` / `esp_wifi_set_config` / `esp_wifi_start` / `esp_wifi_scan_start` / `esp_wifi_connect` / `esp_wifi_disconnect`。
2. 控制面通过 **UART1** 向 Pulse `VirtualWifiController` 发送文本协议指令：
   - `PULSE_WIFI SCAN` → 返回虚拟路由器 SSID 与 RSSI
   - `PULSE_WIFI CONNECT <ssid> [password]` → 校验虚拟 AP 密码与链路状态，返回 `+CONNECTED 10.0.2.15` 或 `+AUTH_FAIL`
   - `PULSE_WIFI DISCONNECT` / `PULSE_WIFI STATUS`
3. 数据面通过 QEMU `open_eth` + User-mode SLiRP NAT 接入 LwIP（虚拟 IP `10.0.2.15`），配合 Pulse “Wi-Fi / 网络”面板可配置端口转发（例如宿主机 `127.0.0.1:8080 -> 80`）。
