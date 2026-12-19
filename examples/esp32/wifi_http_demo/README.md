# ESP32 虚拟 Wi-Fi HTTP Server 示例 (`wifi_http_demo`)

演示在 **Pulse 桌面端 + Espressif QEMU** 中运行标准 ESP-IDF `esp_http_server`：

## 编译与加载

```bash
cd examples/esp32/wifi_http_demo
idf.py set-target esp32
idf.py build
```

1. 在 Pulse 桌面端切换到 **`esp32-devkitc`**（或 **`esp32-s3-iot`**）预设板卡；
2. 拖入 `build/wifi_http_demo.elf`（或 `build/flasher_args.json` 所在目录构建出的镜像）并点击 **运行**；
3. 打开右侧 **“网络”** 标签页：
   - 确认虚拟 AP `PulseLab-2.4G`（或配置自定义 SSID/密码）；
   - 添加端口转发规则 `TCP 127.0.0.1:8080 -> 80`；
   - 点击规则右侧 **打开**（宿主机浏览器访问 `http://127.0.0.1:8080`），点击网页中 `Toggle GPIO2 LED` 即可实时点亮仿真板卡上的 GPIO2 LED。
