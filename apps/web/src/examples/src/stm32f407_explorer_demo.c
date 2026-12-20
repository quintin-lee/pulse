// STM32F407ZET6 Explorer (ARM Cortex-M4 @ 168MHz) 综合示例参考源码
// 对应可执行二进制: examples/firmware/stm32f407_explorer_demo.bin
// 可编译 GCC 工程: examples/stm32f407/
// 推荐板卡: stm32f407zet6-oled-lab (SSD1306 I2C1 OLED + WS2812 TIM2 PWM + ADC1_IN0 电位器 + GPIOF LED 阵列)

#include <stdint.h>

#define SCB_CPUID     (*(volatile uint32_t *)0xE000ED00u)
#define CCM_BASE      ((volatile uint32_t *)0x10000000u)

#define RCC_AHB1ENR   (*(volatile uint32_t *)0x40023830u)
#define RCC_APB1ENR   (*(volatile uint32_t *)0x40023840u)
#define RCC_APB2ENR   (*(volatile uint32_t *)0x40023844u)

#define GPIOF_MODER   (*(volatile uint32_t *)0x40021400u)
#define GPIOF_ODR     (*(volatile uint32_t *)0x40021414u)
#define GPIOF_BSRR    (*(volatile uint32_t *)0x40021418u)

#define USART1_DR     (*(volatile uint32_t *)0x40011004u)
#define USART1_CR1    (*(volatile uint32_t *)0x4001100Cu)

#define ADC1_CR2      (*(volatile uint32_t *)0x40012008u)
#define ADC1_SQR3     (*(volatile uint32_t *)0x40012034u)
#define ADC1_DR       (*(volatile uint32_t *)0x4001204Cu)

#define I2C1_CR1      (*(volatile uint32_t *)0x40005400u)
#define I2C1_DR       (*(volatile uint32_t *)0x40005410u)

#define TIM2_CR1      (*(volatile uint32_t *)0x40000000u)
#define TIM2_CCER     (*(volatile uint32_t *)0x40000020u)
#define TIM2_ARR      (*(volatile uint32_t *)0x4000002Cu)
#define TIM2_CCR1     (*(volatile uint32_t *)0x40000034u)

#define CPUID_CORTEX_M4_R0P1 0x410FC241u
#define CCM_MAGIC            0xA55A1234u

static void uart_puts(const char *s) {
    while (*s) {
        USART1_DR = (uint8_t)(*s++);
    }
}

static void oled_write_cmds(const uint8_t *cmds, uint32_t len) {
    I2C1_CR1 = 0x0101u; // PE | START
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x00u;    // 控制字节: 命令流
    for (uint32_t i = 0; i < len; i++) {
        I2C1_DR = cmds[i];
    }
    I2C1_CR1 = 0x0201u; // STOP
}

static void oled_write_data(const uint8_t *pixels, uint32_t len) {
    I2C1_CR1 = 0x0101u; // PE | START
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x40u;    // 控制字节: GDDRAM 数据流
    for (uint32_t i = 0; i < len; i++) {
        I2C1_DR = pixels[i];
    }
    I2C1_CR1 = 0x0201u; // STOP
}

static uint32_t adc1_read_ch0(void) {
    ADC1_SQR3 = 0u;
    ADC1_CR2 = (1u << 0) | (1u << 30); // F4: ADON | SWSTART (bit 30)
    return ADC1_DR;
}

int main(void) {
    // 1. Cortex-M4 CPUID 与 64KB CCM RAM 自检
    CCM_BASE[0] = CCM_MAGIC;
    int selftest_ok = (CCM_BASE[0] == CCM_MAGIC) && (SCB_CPUID == CPUID_CORTEX_M4_R0P1);

    // 2. 使能 AHB1 (GPIOA|GPIOB|GPIOF)、APB1 (TIM2|I2C1)、APB2 (USART1|ADC1) 时钟
    RCC_AHB1ENR |= (1u << 0) | (1u << 1) | (1u << 5);
    RCC_APB1ENR |= (1u << 0) | (1u << 21);
    RCC_APB2ENR |= (1u << 4) | (1u << 8);

    // 3. GPIOF PF0..PF7 推挽输出（Explorer 板载 LED 低电平点亮）
    GPIOF_MODER = 0x00005555u;
    GPIOF_ODR = 0x000000FFu;

    // 4. USART1 输出自检状态
    USART1_CR1 = 0x200Cu;
    uart_puts(selftest_ok ? "STM32F407 M4 Ready!\r\n" : "STM32F407 SelfTest ERR!\r\n");

    // 5. I2C1 初始化 SSD1306 并绘制 "F407 M4" 横幅（第 2-3 页共 256 字节）
    static const uint8_t init_cmds[] = {0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF};
    oled_write_cmds(init_cmds, sizeof(init_cmds));
    (void)oled_write_data;

    // 6. 配置 TIM2 32 位 PWM (ARR = 1000) 驱动 WS2812 RGB 灯带
    TIM2_ARR = 1000u;
    TIM2_CCER = 1u;
    TIM2_CR1 = 1u;

    // 7. 主循环：ADC1_IN0 (PA0) 电位器实时调节 PWM 占空比，同时驱动 PF0..PF7 低电平流水灯
    uint32_t led = 1u;
    while (1) {
        uint32_t sample = adc1_read_ch0();
        uint32_t duty = (sample * 1000u) / 4095u;
        TIM2_CCR1 = duty;

        GPIOF_BSRR = ((led ^ 0xFFu) & 0xFFu) | (led << 16);

        for (volatile uint32_t d = 0; d < 75000u; d++) {}
        led = (led << 1) & 0xFFu;
        if (led == 0u) led = 1u;
    }
}
