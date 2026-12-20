/*
 * STM32F407ZET6 Explorer bare-metal example (Cortex-M4, Thumb-2, no libc).
 *
 * Build:
 *   make -C examples/stm32f407
 * Run in Pulse51 CLI:
 *   cargo run -p pulse51-cli -- run --mcu stm32f407zet6 --max-cycles 20000 examples/stm32f407/build/stm32f407_explorer.elf
 */
#include <stdint.h>

extern uint32_t _estack;
extern uint32_t _sidata;
extern uint32_t _sdata;
extern uint32_t _edata;
extern uint32_t _sbss;
extern uint32_t _ebss;

#define SCB_CPUID     (*(volatile uint32_t *)0xE000ED00u)
#define SCB_CPACR     (*(volatile uint32_t *)0xE000ED88u)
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

static volatile uint32_t ccm_scratch __attribute__((section(".ccmram")));

void Reset_Handler(void);
void Default_Handler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 82] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 97] = Default_Handler,
};

void Default_Handler(void) {
    while (1) {}
}

void Reset_Handler(void) {
    uint32_t *src = &_sidata;
    uint32_t *dst = &_sdata;
    while (dst < &_edata) {
        *dst++ = *src++;
    }
    dst = &_sbss;
    while (dst < &_ebss) {
        *dst++ = 0u;
    }
    /* Enable Cortex-M4F FPv4-SP coprocessors (CP10 and CP11 full access) */
    SCB_CPACR |= (0xFu << 20);
    __asm volatile("dsb\nisb");
    (void)main();
    while (1) {}
}

static void uart_puts(const char *s) {
    while (*s) {
        USART1_DR = (uint8_t)(*s++);
    }
}

static void uart_put_hex32(uint32_t v) {
    static const char HEX[] = "0123456789ABCDEF";
    for (int shift = 28; shift >= 0; shift -= 4) {
        USART1_DR = (uint8_t)HEX[(v >> shift) & 0xFu];
    }
}

static void oled_write_cmds(const uint8_t *cmds, uint32_t len) {
    I2C1_CR1 = 0x0101u; /* PE | START */
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x00u;    /* Command stream */
    for (uint32_t i = 0; i < len; i++) {
        I2C1_DR = cmds[i];
    }
    I2C1_CR1 = 0x0201u; /* STOP */
}

static void oled_draw_banner_f407(void) {
    static const uint8_t glyph_f[5] = {0x7F, 0x09, 0x09, 0x09, 0x01};
    static const uint8_t glyph_4[5] = {0x18, 0x14, 0x12, 0x7F, 0x10};
    static const uint8_t glyph_0[5] = {0x3E, 0x51, 0x49, 0x45, 0x3E};
    static const uint8_t glyph_7[5] = {0x01, 0x71, 0x09, 0x05, 0x03};
    static const uint8_t glyph_m[5] = {0x7F, 0x02, 0x0C, 0x02, 0x7F};
    static const uint8_t glyph_sp[5] = {0x00, 0x00, 0x00, 0x00, 0x00};
    static const uint8_t *const text[7] = {
        glyph_f, glyph_4, glyph_0, glyph_7, glyph_sp, glyph_m, glyph_4,
    };

    uint8_t page2[128];
    uint8_t page3[128];
    for (uint32_t x = 0; x < 128; x++) {
        page2[x] = 0;
        page3[x] = 0;
    }

    const uint32_t x0 = (128u - (7u * 12u - 2u)) / 2u;
    for (uint32_t idx = 0; idx < 7; idx++) {
        uint32_t cx = x0 + idx * 12u;
        for (uint32_t gx = 0; gx < 5; gx++) {
            uint8_t b = text[idx][gx];
            uint8_t p2 = 0;
            uint8_t p3 = 0;
            for (uint32_t row = 0; row < 4; row++) {
                if ((b >> row) & 1u) {
                    p2 |= (uint8_t)(3u << (row * 2u));
                }
                if ((b >> (row + 4u)) & 1u) {
                    p3 |= (uint8_t)(3u << (row * 2u));
                }
            }
            page2[cx + gx * 2u] = p2;
            page2[cx + gx * 2u + 1u] = p2;
            page3[cx + gx * 2u] = p3;
            page3[cx + gx * 2u + 1u] = p3;
        }
    }

    I2C1_CR1 = 0x0101u; /* PE | START */
    I2C1_DR = 0x3Cu << 1;
    I2C1_DR = 0x40u;    /* GDDRAM data stream */
    for (uint32_t x = 0; x < 128; x++) {
        I2C1_DR = page2[x];
    }
    for (uint32_t x = 0; x < 128; x++) {
        I2C1_DR = page3[x];
    }
    I2C1_CR1 = 0x0201u; /* STOP */
}

static uint32_t adc1_read_ch0(void) {
    ADC1_SQR3 = 0u;
    ADC1_CR2 = (1u << 0) | (1u << 30); /* ADON | SWSTART (F4 bit 30) */
    return ADC1_DR;
}

int main(void) {
    ccm_scratch = CCM_MAGIC;
    uint32_t cpuid = SCB_CPUID;
    volatile float f_a = 2.0f;
    volatile float f_b = 1.5f;
    float f_res = __builtin_sqrtf(f_a * f_a) * f_b + 0.5f; /* 2.0 * 1.5 + 0.5 = 3.5 -> *10 = 35 */
    uint32_t fpu_check = (uint32_t)(f_res * 10.0f);

    RCC_AHB1ENR |= (1u << 0) | (1u << 1) | (1u << 5); /* GPIOA | GPIOB | GPIOF */
    RCC_APB1ENR |= (1u << 0) | (1u << 21);            /* TIM2 | I2C1 */
    RCC_APB2ENR |= (1u << 4) | (1u << 8);             /* USART1 | ADC1 */

    GPIOF_MODER = 0x00005555u; /* PF0..PF7 push-pull output */
    GPIOF_ODR = 0x000000FFu;   /* Active-low LEDs initially off */

    USART1_CR1 = 0x200Cu;      /* UE | TE | RE */
    uart_puts("STM32F407 CPUID=");
    uart_put_hex32(cpuid);
    uart_puts(" CCM=");
    uart_put_hex32(ccm_scratch);
    uart_puts(" FPU=");
    uart_put_hex32(fpu_check);
    uart_puts("\r\n");

    static const uint8_t init_cmds[] = {0xAE, 0x20, 0x00, 0x21, 0, 127, 0x22, 2, 3, 0xAF};
    oled_write_cmds(init_cmds, sizeof(init_cmds));
    oled_draw_banner_f407();

    TIM2_ARR = 1000u;
    TIM2_CCER = 1u;
    TIM2_CR1 = 1u;

    uint32_t led = 1u;
    while (1) {
        uint32_t sample = adc1_read_ch0();
        float duty_f = ((float)sample * 1000.0f) / 4095.0f;
        TIM2_CCR1 = (uint32_t)duty_f;
        GPIOF_BSRR = ((led ^ 0xFFu) & 0xFFu) | (led << 16);

        for (volatile uint32_t d = 0; d < 75000u; d++) {}
        led = (led << 1) & 0xFFu;
        if (led == 0u) {
            led = 1u;
        }
    }
}
