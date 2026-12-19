// ESP32-C3 SuperMini (RISC-V RV32IMC @ 160MHz) 示例参考源码
// 对应可执行二进制: examples/firmware/esp32c3_oled_rgb_adc.bin
// 推荐板卡: esp32-c3-supermini (SSD1306 I2C0 + WS2812 LEDC PWM + ADC 电位器滑块)

#include <stdint.h>

#define UART0_FIFO        (*(volatile uint32_t *)0x60000000u)
#define GPIO_OUT_REG      (*(volatile uint32_t *)0x60004004u)
#define GPIO_OUT_W1TS     (*(volatile uint32_t *)0x60004008u)
#define GPIO_ENABLE_W1TS  (*(volatile uint32_t *)0x60004024u)
#define I2C0_CTR_REG      (*(volatile uint32_t *)0x60013004u)
#define I2C0_DATA_REG     (*(volatile uint32_t *)0x6001301Cu)
#define I2C0_SLAVE_ADDR   (*(volatile uint32_t *)0x600130F8u)
#define LEDC_CH0_DUTY     (*(volatile uint32_t *)0x60019008u)
#define SAR_ADC_CH0       (*(volatile uint32_t *)0x60040000u)
#define USB_JTAG_EP1      (*(volatile uint32_t *)0x60043000u)

static void puts_reg(volatile uint32_t *reg, const char *s) {
    while (*s) {
        *reg = (uint8_t)(*s++);
    }
}

int main(void) {
    // 同时向 UART0 与 USB-Serial/JTAG 输出启动信息
    puts_reg(&UART0_FIFO, "Hello ESP32-C3 RV32IMC!\r\n");
    puts_reg(&USB_JTAG_EP1, "USB-JTAG OK\r\n");

    // 配置 I2C0 目标地址 0x3C 并初始化 SSD1306 显示 "ESP32-C3" 横幅
    I2C0_SLAVE_ADDR = 0x3Cu;
    static const uint8_t cmds[] = {0x00, 0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF};
    for (uint32_t i = 0; i < sizeof(cmds); i++) {
        I2C0_DATA_REG = cmds[i];
    }
    I2C0_CTR_REG = (1u << 5); // TRANS_START

    // 使能 GPIO2 状态指示引脚
    GPIO_ENABLE_W1TS = (1u << 2);
    GPIO_OUT_W1TS = (1u << 2);

    // 实时读取 ADC0 (0..4095) 并按千分比映射至 LEDC PWM，控制 WS2812 亮度
    while (1) {
        uint32_t adc = SAR_ADC_CH0 & 0x0FFFu;
        uint32_t duty_permille = (adc * 1000u) / 4095u;
        LEDC_CH0_DUTY = (duty_permille << 4);
        GPIO_OUT_REG ^= (1u << 2);
        for (volatile uint32_t d = 0; d < 150000u; d++) {}
    }
}
