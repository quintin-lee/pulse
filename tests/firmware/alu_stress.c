#include <8052.h>

volatile unsigned char sink;

unsigned char sum_array(const unsigned char *buf, unsigned char n) {
    unsigned char acc = 0;
    while (n--) acc += *buf++;
    return acc;
}

void main(void) {
    // 1. 算术与有符号溢出 (OV / AC / CY)
    signed char a = 100, b = 50;
    signed char c = a + b;      // 触发有符号正溢出
    sink = (unsigned char)c;

    // 2. 乘除法 (MUL AB / DIV AB)
    unsigned int prod = (unsigned int)17 * 23;
    sink = (unsigned char)(prod / 7) + (unsigned char)(prod % 7);

    // 3. 位操作与端口读-改-写
    P1 = 0x55;
    P1_0 = 0;
    P1 ^= 0x0F;

    // 4. 函数调用、堆栈与查表
    static const unsigned char tbl[4] = { 11, 22, 33, 44 };
    P2 = sum_array(tbl, 4);

    while (1); // 触发 pulse51-cli 的 80 FE 自动停机检测
}
