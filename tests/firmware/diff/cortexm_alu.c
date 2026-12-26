/* Cortex-M3 差分语料：只使用内核指令与 SRAM，不触碰任何外设。
 * 用于与 QEMU(netduino2) 逐指令比对 ALU/移位/乘除/分支/栈/子程序 的寄存器结果。 */
typedef unsigned int u32;
typedef int i32;
typedef unsigned short u16;
typedef unsigned char u8;

extern u32 _estack;
void Reset_Handler(void);
void Default_Handler(void) { while (1) {} }

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[64] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 63] = Default_Handler,
};

static volatile u32 g_sink[8];

__attribute__((noinline)) static u32 mix_rounds(u32 a, u32 b, u32 rounds) {
    u32 r = 0;
    for (u32 i = 0; i < rounds; i++) {
        r += (a ^ (b >> (i & 7))) * (i * 3u + 1u);
        a = (a << 1) | (a >> 31);
        b ^= (r >> 3) + (u32)(-i);
    }
    return r;
}

__attribute__((noinline)) static u32 branch_game(u32 in) {
    u32 a = in, b = in * 7u + 3u;
    if (a < b) {
        a = (a + b) >> 1;
    } else if (a == b) {
        a ^= 0x5a5a5a5au;
    } else {
        a -= b;
    }
    i32 s = (i32)a;
    for (i32 i = 0; i < 12; i++) {
        s = s * 3 + (i << 2);
        if ((s & 0x3) == 0) {
            s ^= 0x1234;
        }
        if (s < 0) {
            s = -s;
        }
    }
    return (u32)s;
}

__attribute__((noinline)) static u32 mem_ops(u32 *buf, u32 len) {
    u32 acc = 0;
    for (u32 i = 0; i < len; i++) {
        buf[i] = (i * 0x01010101u) ^ (acc << 1);
        acc += buf[i] >> (i & 7);
    }
    u16 *h = (u16 *)buf;
    for (u32 i = 0; i < len; i++) {
        h[i * 2] = (u16)(h[i * 2] + 0x1234u);
        u8 *p = (u8 *)&h[i * 2 + 1];
        *p = (u8)(*p ^ 0x5Au);
        acc ^= (u32)h[i * 2] + (u32)(*p);
    }
    return acc;
}

__attribute__((noinline)) static u32 clz_rev(u32 x) {
    u32 n = 0;
    for (u32 i = 0; i < 32; i++) {
        if ((x & (1u << i)) == 0) {
            n += 1;
        }
        x = (x >> 1) | (x << 31);
    }
    return n ^ x;
}

void Reset_Handler(void) {
    u32 buf[16];
    g_sink[0] = mix_rounds(0x12345678u, 0x9ABCDEF0u, 6);
    g_sink[1] = branch_game(g_sink[0] ^ 0x13579BDFu);
    g_sink[2] = mem_ops(buf, 16);
    g_sink[3] = clz_rev(g_sink[2] | 0x80000001u);
    g_sink[4] = (u32)(-g_sink[1]);
    g_sink[5] = (g_sink[0] + g_sink[3]) * 0x01000193u;
    g_sink[6] = g_sink[4] >> 5;
    g_sink[7] = buf[3] ^ buf[11];
    while (1) {
        __asm volatile("nop");
    }
}
