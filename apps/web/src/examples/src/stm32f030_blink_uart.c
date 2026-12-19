// STM32F030C8T6 (ARM Cortex-M0 @ 48MHz) 示例参考源码
// 对应可执行二进制: examples/firmware/stm32f030_blink_uart.bin
// 推荐板卡: stm32f030-lab (PA 8 位 LED 阵列 + 逻辑分析仪)

#include <stdint.h>

#define GPIOA_MODER (*(volatile uint32_t *)0x48000000u)
#define GPIOA_ODR   (*(volatile uint32_t *)0x48000014u)
#define USART1_CR1  (*(volatile uint32_t *)0x40013800u)
#define USART1_TDR  (*(volatile uint32_t *)0x40013828u)

static void delay_cycles(volatile uint32_t count) {
    while (count--) {
        __asm__ volatile("nop");
    }
}

static void uart1_puts(const char *s) {
    while (*s) {
        USART1_TDR = (uint8_t)(*s++);
    }
}

int main(void) {
    // 配置 PA0..PA7 为推挽输出 (MODER 每引脚 2 bit = 0b01)
    GPIOA_MODER = 0x00005555u;

    // 使能 USART1 (UE | TE | RE) 并打印启动信息
    USART1_CR1 = 0x0Du;
    uart1_puts("Hello STM32F030!\r\n");

    // PA0..PA7 循环流水灯
    uint32_t led = 1u;
    while (1) {
        GPIOA_ODR = led;
        delay_cycles(520000u);
        led = (led << 1) & 0xFFu;
        if (led == 0u) {
            led = 1u;
        }
    }
}
