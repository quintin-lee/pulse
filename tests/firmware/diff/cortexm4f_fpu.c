/* Cortex-M4F 差分语料：FPU 单精度运算 + 整数转换，结果写入 g_regs 供寄存器比对。 */
typedef unsigned int u32;
extern u32 _estack;
void Reset_Handler(void);
void Default_Handler(void) { while (1) {} }

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[64] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 63] = Default_Handler,
};

#define FPCCR (*(volatile u32 *)0xE000EF34u)
#define FPCCR_ASPEN (1u << 31)
#define FPCCR_LSPEN (1u << 30)

__attribute__((noinline)) static float poly(float x) {
    float a = x * x + 1.5f;
    float b = a * 0.25f - x * 3.0f;
    float c = b / (x + 2.0f);
    return c + (float)(int)(a * 8.0f);
}

void Reset_Handler(void) {
    /* 启用 FPU（CP10/CP11 full access） */
    *(volatile u32 *)0xE000ED88u |= (0xFu << 20);
    __asm volatile("dsb" ::: "memory");
    __asm volatile("isb" ::: "memory");

    volatile u32 out[4];
    float acc = 0.0f;
    for (int i = 1; i <= 6; i++) {
        acc += poly((float)i * 0.5f);
    }
    out[0] = (u32)(int)acc;
    out[1] = *(u32 *)&acc;
    out[2] = (u32)(int)(acc * 100.0f);
    out[3] = FPCCR & (FPCCR_ASPEN | FPCCR_LSPEN);
    while (1) {
        __asm volatile("nop");
    }
}
