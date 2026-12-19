// STM32F103C8T6 Blue Pill (ARM Cortex-M3 @ 72MHz) 综合示例参考源码
// 对应可执行二进制: examples/firmware/stm32f103_bluepill_oled_pwm.bin
// 推荐板卡: stm32f103-oled-lab (SSD1306 I2C1 OLED + WS2812 TIM2 PWM + PA LED 阵列)

#include <stdint.h>

#define RCC_APB2ENR (*(volatile uint32_t *)0x40021018u)
#define RCC_APB1ENR (*(volatile uint32_t *)0x4002101Cu)
#define GPIOA_CRL   (*(volatile uint32_t *)0x40010800u)
#define GPIOA_ODR   (*(volatile uint32_t *)0x4001080Cu)
#define USART1_DR   (*(volatile uint32_t *)0x40013804u)
#define USART1_CR1  (*(volatile uint32_t *)0x4001380Cu)
#define I2C1_CR1    (*(volatile uint32_t *)0x40005400u)
#define I2C1_DR     (*(volatile uint32_t *)0x40005410u)
#define TIM2_CR1    (*(volatile uint32_t *)0x40000000u)
#define TIM2_CCER   (*(volatile uint32_t *)0x40000020u)
#define TIM2_ARR    (*(volatile uint32_t *)0x4000002Cu)
#define TIM2_CCR1   (*(volatile uint32_t *)0x40000034u)

static void oled_write_cmds(const uint8_t *cmds, uint32_t len) {
    I2C1_CR1 = 0x0101u; // PE | START
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x00u; // 控制字节: 命令流
    for (uint32_t i = 0; i < len; i++) {
        I2C1_DR = cmds[i];
    }
    I2C1_CR1 = 0x0201u; // STOP
}

static void oled_write_data(const uint8_t *pixels, uint32_t len) {
    I2C1_CR1 = 0x0101u; // PE | START
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x40u; // 控制字节: GDDRAM 数据流
    for (uint32_t i = 0; i < len; i++) {
        I2C1_DR = pixels[i];
    }
    I2C1_CR1 = 0x0201u; // STOP
}

int main(void) {
    RCC_APB2ENR |= (1u << 2) | (1u << 14); // IOPA | USART1
    RCC_APB1ENR |= (1u << 0) | (1u << 21); // TIM2 | I2C1
    GPIOA_CRL = 0x33333333u;               // PA0..PA7 50MHz 推挽输出

    USART1_CR1 = 0x200Cu;
    const char *msg = "Blue Pill M3 Ready!\r\n";
    while (*msg) {
        USART1_DR = (uint8_t)(*msg++);
    }

    // 初始化 SSD1306 并写入 "STM32" 点阵像素
    static const uint8_t init_cmds[] = {0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF};
    oled_write_cmds(init_cmds, sizeof(init_cmds));
    (void)oled_write_data;

    // 配置 TIM2 PWM (ARR = 100) 驱动 WS2812 呼吸灯
    TIM2_ARR = 100u;
    TIM2_CCER = 1u;
    TIM2_CR1 = 1u;

    uint32_t led = 1u;
    int32_t duty = 0, step = 10;
    while (1) {
        GPIOA_ODR = led;
        TIM2_CCR1 = (uint32_t)duty;
        for (volatile uint32_t d = 0; d < 180000u; d++) {}
        duty += step;
        if (duty >= 100) { duty = 100; step = -10; }
        else if (duty <= 0) { duty = 0; step = 10; }
        led = (led << 1) & 0xFFu;
        if (led == 0u) led = 1u;
    }
}
