/*
 * harness.c - scan-loop wrapper around the iec2c generated code, built to
 * WebAssembly with emcc (scripts/build_wasm.sh).
 *
 * This file contains NO control logic. It only:
 *   1. calls config_init__() (plc_init),
 *   2. per plc_scan(): runs config_run__() once, then advances virtual time
 *      by one task period (10 ms, read from common_ticktime__),
 *   3. reads/writes the located variables (%IX inputs, %QX/%QW outputs),
 *   4. reads the unlocated monitor variables CNT_A, CNT_B, STATE of the
 *      program instance (read only).
 *
 * Index order of inputs/outputs = address order in src/PRG_Main.st:
 *   inputs  0..14 = %IX0.0 .. %IX0.7, %IX1.0 .. %IX1.6
 *   outputs 0..6  = %QX0.0 .. %QX0.6, ALARM_CODE = %QW1
 * The name <-> index table lives in plc/plc-bridge.js.
 */
#include <emscripten/emscripten.h>
#include "iec_std_lib.h"
#include "accessor.h"
#include "POUS.h"

TIME __CURRENT_TIME;
BOOL __DEBUG;

/* Storage for every located variable the program uses.
 * The generated code expects a pointer named __<area><size><addr>;
 * the storage itself is ____<area><size><addr>. */
#define __LOCATED_VAR(type, name, ...) type __##name; type *name = &__##name;
#include "LOCATED_VARIABLES.h"
#undef __LOCATED_VAR

extern unsigned long long common_ticktime__; /* ns per tick, from the TASK */
extern PRG_MAIN_data__ RES0__MAININST;      /* PROGRAM MainInst (Config.st) */
void config_init__(void);
void config_run__(unsigned long tick);

static BOOL *const inputs[] = {
    &____IX0_0, &____IX0_1, &____IX0_2, &____IX0_3, &____IX0_4, &____IX0_5, &____IX0_6, &____IX0_7,
    &____IX1_0, &____IX1_1, &____IX1_2, &____IX1_3, &____IX1_4, &____IX1_5, &____IX1_6,
};
static BOOL *const outputs[] = {
    &____QX0_0, &____QX0_1, &____QX0_2, &____QX0_3, &____QX0_4, &____QX0_5, &____QX0_6,
};
#define N_INPUTS ((int)(sizeof inputs / sizeof inputs[0]))
#define N_OUTPUTS ((int)(sizeof outputs / sizeof outputs[0]))

static unsigned long tick;

static void advance_time(void) {
    __CURRENT_TIME.tv_nsec += (long)common_ticktime__;
    while (__CURRENT_TIME.tv_nsec >= 1000000000L) {
        __CURRENT_TIME.tv_nsec -= 1000000000L;
        __CURRENT_TIME.tv_sec++;
    }
}

/* Power-up: virtual time 0, all located variables FALSE/0, program initialised. */
EMSCRIPTEN_KEEPALIVE void plc_init(void) {
    int i;
    tick = 0;
    __CURRENT_TIME.tv_sec = 0;
    __CURRENT_TIME.tv_nsec = 0;
    config_init__();
    for (i = 0; i < N_INPUTS; i++) *inputs[i] = 0;
    for (i = 0; i < N_OUTPUTS; i++) *outputs[i] = 0;
    ____QW1 = 0;
}

/* One PLC scan, then virtual time += one task period. */
EMSCRIPTEN_KEEPALIVE void plc_scan(void) {
    config_run__(tick);
    tick++;
    advance_time();
}

EMSCRIPTEN_KEEPALIVE int plc_input_count(void) { return N_INPUTS; }
EMSCRIPTEN_KEEPALIVE int plc_output_count(void) { return N_OUTPUTS; }

EMSCRIPTEN_KEEPALIVE void plc_set_input(int i, int v) {
    if (i >= 0 && i < N_INPUTS) *inputs[i] = v ? 1 : 0;
}
EMSCRIPTEN_KEEPALIVE int plc_get_input(int i) {
    return (i >= 0 && i < N_INPUTS) ? *inputs[i] : 0;
}
EMSCRIPTEN_KEEPALIVE int plc_get_output(int i) {
    return (i >= 0 && i < N_OUTPUTS) ? *outputs[i] : 0;
}
EMSCRIPTEN_KEEPALIVE int plc_get_alarm_code(void) { return ____QW1; }

EMSCRIPTEN_KEEPALIVE int plc_get_cnt_a(void) { return __GET_VAR(RES0__MAININST.CNT_A); }
EMSCRIPTEN_KEEPALIVE int plc_get_cnt_b(void) { return __GET_VAR(RES0__MAININST.CNT_B); }
EMSCRIPTEN_KEEPALIVE int plc_get_state(void) { return __GET_VAR(RES0__MAININST.STATE); }

EMSCRIPTEN_KEEPALIVE double plc_scan_count(void) { return (double)tick; }
EMSCRIPTEN_KEEPALIVE int plc_tick_ms(void) { return (int)(common_ticktime__ / 1000000ULL); }
