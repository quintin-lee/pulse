/* STM32F407ZET6 bare-metal E2E test: ETH MDIO PHY, SDIO block R/W, and USB-PD IRQ 82 + TX FIFO. */
#include "stm32_test.h"

#define ETH_MACMIIAR MMIO32(0x40028010u)
#define ETH_MACMIIDR MMIO32(0x40028014u)

#define SDIO_POWER   MMIO32(0x40012C00u)
#define SDIO_CLKCR   MMIO32(0x40012C04u)
#define SDIO_ARG     MMIO32(0x40012C08u)
#define SDIO_CMD     MMIO32(0x40012C0Cu)
#define SDIO_RESP1   MMIO32(0x40012C14u)
#define SDIO_DLEN    MMIO32(0x40012C28u)
#define SDIO_DCTRL   MMIO32(0x40012C2Cu)
#define SDIO_FIFO    MMIO32(0x40012C80u)

#define USBPD_STS    MMIO32(0x50050408u)
#define USBPD_PDCNTL MMIO32(0x50050414u)
#define USBPD_IMR    MMIO32(0x50050424u)
#define USBPD_ICR    MMIO32(0x50050428u)
#define USBPD_TX     MMIO32(0x5005042Cu)

static volatile uint32_t g_usbpd_irqs = 0u;

void Reset_Handler(void);
void Default_Handler(void);
void USBPD_IRQHandler(void);
int main(void);

__attribute__((section(".isr_vector"), used))
const void *const g_vector_table[16 + 83] = {
    [0] = &_estack,
    [1] = Reset_Handler,
    [2 ... 97] = Default_Handler,
    [16 + 82] = USBPD_IRQHandler,
};

void Default_Handler(void) {
    test_fail(1u, 0u);
}

void USBPD_IRQHandler(void) {
    uint32_t sts = USBPD_STS;
    USBPD_ICR = sts;
    g_usbpd_irqs = g_usbpd_irqs + 1u;
}

void Reset_Handler(void) {
    copy_data_zero_bss();
    SCB_CPACR |= (0xFu << 20);
    __asm volatile("dsb\nisb");
    (void)main();
    test_fail(2u, g_usbpd_irqs);
}

static uint32_t eth_mdio_read(uint32_t reg) {
    ETH_MACMIIAR = (reg << 6) | 1u;
    return ETH_MACMIIDR & 0xFFFFu;
}

int main(void) {
    /* 1. ETH virtual PHY ID1/ID2 (Marvell 88E1112) */
    uint32_t id1 = eth_mdio_read(2u);
    uint32_t id2 = eth_mdio_read(3u);
    if (id1 != 0x88E1u || id2 != 0x5112u) {
        test_fail(3u, (id1 << 16) | id2);
    }

    /* 2. SDIO init + 512B block write/readback at LBA 1 */
    SDIO_POWER = 3u;
    SDIO_CLKCR = (1u << 8);
    SDIO_ARG = 0u;
    SDIO_CMD = 0x0400u; /* CMD0 */
    SDIO_ARG = 0x1AAu;
    SDIO_CMD = 0x0448u; /* CMD8 */
    SDIO_ARG = 0u;
    SDIO_CMD = 0x0477u; /* CMD55 */
    SDIO_ARG = 0x40FF8000u;
    SDIO_CMD = 0x0469u; /* ACMD41 */
    SDIO_ARG = 0u;
    SDIO_CMD = 0x04C2u; /* CMD2 */
    SDIO_CMD = 0x0443u; /* CMD3 */
    uint32_t rca = SDIO_RESP1 & 0xFFFF0000u;
    SDIO_ARG = rca;
    SDIO_CMD = 0x0447u; /* CMD7 */
    SDIO_ARG = 512u;
    SDIO_CMD = 0x0450u; /* CMD16 */

    /* CMD24 write block 1 */
    SDIO_DLEN = 512u;
    SDIO_ARG = 1u;
    SDIO_CMD = 0x0458u; /* CMD24 */
    SDIO_DCTRL = (9u << 4) | 1u; /* 512B | DTEN */
    SDIO_FIFO = 0x5344494Fu; /* "SDIO" */
    for (uint32_t i = 1u; i < 128u; i++) {
        SDIO_FIFO = i;
    }

    /* CMD17 read block 1 */
    SDIO_DLEN = 512u;
    SDIO_ARG = 1u;
    SDIO_CMD = 0x0451u; /* CMD17 */
    SDIO_DCTRL = (9u << 4) | (1u << 1) | 1u; /* 512B | DTDIR | DTEN */
    uint32_t first_word = SDIO_FIFO;
    for (uint32_t i = 1u; i < 128u; i++) {
        (void)SDIO_FIFO;
    }
    if (first_word != 0x5344494Fu) {
        test_fail(4u, first_word);
    }

    /* 3. USB-PD IRQ 82 (STS_PD_READY | STS_TX_DONE) + TX FIFO */
    NVIC_ISER2 = (1u << (82u - 64u));
    USBPD_IMR = (1u << 1) | (1u << 3);
    USBPD_PDCNTL = 1u; /* PD_START -> STS_PD_READY */
    USBPD_TX = 0xCAFE1234u; /* -> STS_TX_DONE */
    for (uint32_t i = 0; i < 5000u; i++) {
        if (g_usbpd_irqs >= 2u) {
            break;
        }
    }
    if (g_usbpd_irqs < 2u) {
        test_fail(5u, g_usbpd_irqs);
    }

    test_pass((id1 << 16) | id2, 0x10000u | (g_usbpd_irqs & 0xFFFFu));
    return 0;
}
