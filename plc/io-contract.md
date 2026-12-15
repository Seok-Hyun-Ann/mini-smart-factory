# PLC I/O 계약

브라우저 설비 모델·화면·테스트가 PLC 프로그램과 주고받는 값의 약속이다.
제어 로직은 `src/*.st`(원본 PLC 저장소 커밋 7c0ceae 그대로)를 MATIEC으로 컴파일한 코드만 쓴다.
아래 모든 내용의 근거는 `src/` 원문(파일:줄)이다. JS는 이 표대로 입력을 넣고 출력을 읽기만 한다.

표기: **[확인]** = WASM 빌드에서 실제로 돌려 확인함, **[원문]** = 원문을 읽고 적음(따로 돌려 보지 않음).

## 1. 스캔과 시간

- 태스크 주기 10 ms: `src/Config.st:7` `TASK MainTask(INTERVAL := T#10ms ...)`.
- `scan()` 1번 = `PRG_Main` 1번 실행 → 그 뒤 PLC 가상 시간 +10 ms (`plc/harness.c`).
  N번째 스캔(1부터)에서 프로그램이 보는 시간은 (N-1)×10 ms. **[확인]**
- 출력은 같은 스캔의 입력으로 결정된다. 예: `EMG_STOP`을 FALSE로 쓰고 `scan()` 1번 → 바로 `MC_FWD` FALSE. **[확인]**
- 권장 틱 순서(1틱 = 10 ms): 설비 모델 10 ms 전진 → 센서·버튼 값을 `setInputs()` → `scan()` → `getOutputs()`를 설비에 적용.
- 전원 투입 시 모든 입력은 FALSE다. **첫 `scan()` 전에 b접점(`PB_STOP`, `EMG_STOP`, `OL_OK`)을 TRUE로** 써야 한다.
  그러지 않으면 첫 스캔에 비상정지·과부하 알람이 래치된다. 브리지는 기본값을 대신 넣지 않는다. **[확인]**

## 2. 입력 (%IX) — `src/PRG_Main.st:11-25`

| 이름 | 주소 | 접점 | TRUE의 뜻 | 평상시 |
|---|---|---|---|---|
| PB_START_FWD | %IX0.0 | a | 정회전 기동 버튼 누름 | FALSE |
| PB_START_REV | %IX0.1 | a | 역회전 기동 버튼 누름 (걸림 제거용) | FALSE |
| PB_STOP | %IX0.2 | **b** | 정지 버튼 **안 누름** (누르면 FALSE) | **TRUE** |
| EMG_STOP | %IX0.3 | **b** | 비상정지 **안 누름** (누르면 FALSE) | **TRUE** |
| OL_OK | %IX0.4 | **b** | 열동계전기 정상 (트립 = 과부하면 FALSE) | **TRUE** |
| PB_RESET | %IX0.5 | a | 알람 리셋 버튼 누름 | FALSE |
| SEN_ENTRY | %IX0.6 | - | 입구 센서에 제품 있음 | FALSE |
| SEN_TYPE_B | %IX0.7 | - | 입구에서 B품 판별됨 | FALSE |
| SEN_DIVERT | %IX1.0 | - | 분기(푸셔) 위치 센서에 제품 있음 | FALSE |
| LS_PUSH_EXT | %IX1.1 | - | 푸셔 전진 끝 | FALSE |
| LS_PUSH_RET | %IX1.2 | - | 푸셔 후진 끝(원점) | **TRUE** (푸셔가 원점에 있을 때) |
| SS_AUTO | %IX1.3 | - | 자동 (FALSE = 수동, 선택 스위치 단선 시 수동) | TRUE(자동 운전 시) |
| PB_JOG_FWD | %IX1.4 | a | 수동 정회전 조그 | FALSE |
| PB_JOG_REV | %IX1.5 | a | 수동 역회전 조그 | FALSE |
| PB_PUSH_MAN | %IX1.6 | a | 수동 푸셔 전진 | FALSE |

b접점 의미: `src/40_FB_SortConveyor.st:7`, `:32-34`. 자동/수동: `:8`, `:41`.

## 3. 출력 (%QX/%QW) — `src/PRG_Main.st:27-34`

| 이름 | 주소 | 뜻 | 근거 (40_FB_SortConveyor.st) |
|---|---|---|---|
| MC_FWD | %QX0.0 | 정회전 접촉기 → 벨트 정방향 | `:303` |
| MC_REV | %QX0.1 | 역회전 접촉기 → 벨트 역방향 | `:304` |
| SOL_PUSH | %QX0.2 | 푸셔 솔레노이드 (단동: OFF = 스프링 후진) | `:49`, `:305` |
| LAMP_RUN | %QX0.3 | 운전 램프 = STATE 1 또는 2 | `:306` |
| LAMP_ALARM | %QX0.4 | 알람 램프 = 래치된 알람 있음 | `:308` |
| BUZZER | %QX0.5 | 부저 | `:309` |
| LAMP_AUTO | %QX0.6 | 자동 모드 램프 = SS_AUTO | `:310` |
| ALARM_CODE | %QW1 | 알람 코드 (WORD, 아래 5절) | `:307` |

`MC_FWD`와 `MC_REV`는 어떤 스캔에도 동시에 TRUE가 되지 않는다: `src/10_FB_MotorRevFwd.st:7`, `:32-43`.

## 4. 모니터 값 (주소 없음) — `src/PRG_Main.st:38-40`

| 이름 | 형 | 뜻 |
|---|---|---|
| STATE | INT | 0 STOP, 1 RUN_FWD, 2 RUN_REV, 3 MANUAL, 9 ALARM (`40_FB_SortConveyor.st:56`, `:61-65`) |
| CNT_A | UINT | A품(양품) 통과 수, 65535에서 멈춤 (`:225-227`) |
| CNT_B | UINT | B품 배출 수, 65535에서 멈춤 (`:232-234`) |

프로그램 인스턴스 `MainInst` 안의 변수이며 읽기만 한다. **[확인]**

## 5. 알람 코드 (ALARM_CODE 비트) — `40_FB_SortConveyor.st:53`, `:74-78`, `:128-142`

| 비트 | 값 | 이름 | 원인 (발생 조건) | 근거 |
|---|---|---|---|---|
| bit0 | 1 (16#0001) | 비상정지 | `EMG_STOP` = FALSE | `:129-131` |
| bit1 | 2 (16#0002) | 과부하 트립 | `OL_OK` = FALSE | `:132-134` |
| bit2 | 4 (16#0004) | 입구 걸림 | STATE = RUN_FWD 이면서 `SEN_ENTRY`가 **5 s(T_JAM) 연속 ON** | `:72`, `:125`, `:135-137` |
| bit3 | 8 (16#0008) | 푸셔 리밋 타임아웃 | 솔레노이드 ON 뒤 2 s(T_PUSH) 안에 `LS_PUSH_EXT` 미도달, 또는 OFF 뒤 2 s 안에 `LS_PUSH_RET` 미도달. 감시는 STATE = RUN_FWD 또는 MANUAL일 때만 | `:73`, `:138-140`, `:297-301`, `src/20_FB_Cylinder.st:5-9`, `:32-60` |

- 여러 비트가 함께 설 수 있다(OR). 비트는 원인이 사라져도 **래치**된다: `src/30_FB_AlarmMgr.st:37`.
- 래치되지 않은 새 비트가 생기면 부저 ON: `30_FB_AlarmMgr.st:34-36`.
- 알람이 있으면 STATE = 9가 최우선(`40_FB_SortConveyor.st:155-156`), 모터 즉시 정지(`:293` PERMIT), 푸셔 명령 OFF.
- 확인한 예 **[확인]**: 비상정지 → 1 스캔 만에 코드 1·STATE 9·MC_FWD FALSE. 과부하 → 코드 2. 입구 센서를 RUN_FWD에서 계속 ON → 501 스캔 뒤 코드 4. 푸셔 전진·후진 리밋 미도달 → 201 스캔 뒤 코드 8.

### 리셋 — `30_FB_AlarmMgr.st:30`, `:40-46`, `40_FB_SortConveyor.st:141-145`

- `PB_RESET`의 **상승 에지**에서만 처리한다. 누르고 있는 것(레벨)만으로는 아무 일도 없다. **[확인]**
- 리셋 성공 조건(모두 TRUE): 지금 발생 중인 원인 없음, `EMG_STOP`, `OL_OK`, `NOT SEN_ENTRY`, `LS_PUSH_RET` (`:141`).
  하나라도 안 맞으면 **부저만 꺼지고** 코드·램프는 그대로다. **[확인]**
- 성공하면 코드 0, STATE 9 → 0(STOP). 자동 재기동 없음. 수동 선택 중이면 MANUAL로.
- 그 뒤 기동하려면: 기동 버튼을 **한 번 뗐다가 다시** 눌러야 한다(NeedRelease: 설정 `:285-287`, 해제 `:183-185`, 기동 조건 `:187`). 리셋 스캔에 이미 기동 버튼이 눌려 있었다면 떼기 전까지 기동하지 않는다. **[확인]**
- 따라서 설비 모델의 고장 주입을 풀 때: 과부하는 `OL_OK` TRUE로, 센서 고장은 `SEN_ENTRY` FALSE로, 실린더 걸림은 푸셔를 원점(`LS_PUSH_RET` TRUE)으로 돌려놔야 리셋된다.

## 6. 운전 동작 요약 — `40_FB_SortConveyor.st`

- **기동** (STOP에서, `:180-206`): `PB_START_FWD` 누름 + `EMG_STOP`·`OL_OK`·`PB_STOP` TRUE + 알람 없음 + Motor.READY + NeedRelease 해제 → RUN_FWD. 정/역 버튼 동시면 기동 안 함(`:189-203`).
- **재기동 지연** T_RESTART 500 ms (`:71`, `10_FB_MotorRevFwd.st:20`, `:52-53`): 모터 두 출력이 500 ms 이상 OFF여야 READY. 전원 투입 직후에도 적용 → 첫 기동은 약 0.5 s 뒤부터 받아들여진다(52번째 스캔에 기동). **[확인]**
- **버튼은 스캔마다 레벨로 읽는다.** READY 전에 눌렀다 뗀 기동은 그냥 무시된다. 화면 버튼은 최소 1 스캔(10 ms) 이상 TRUE를 유지해야 한다. **[확인]**
- **정지**: RUN 중 `PB_STOP` FALSE → STOP (`:210-211`, `:247-248`). 정지 버튼을 누른 채로는 기동 안 됨(`:186`).
- **역회전** RUN_REV (`:245-249`): 분류·카운트·걸림 감시 없음.
- **수동** (`SS_AUTO` FALSE, `:157-158`, `:251-272`): 즉시 STATE 3. 조그·수동 푸셔는 누르는 동안만. 수동 진입 후 버튼을 한 번 뗀 것을 본 뒤에만 유효(`:163-173`). 조그는 푸셔가 원점(`LS_PUSH_RET`)이고 솔레노이드 OFF일 때만, 푸셔는 모터가 멈춰 있을 때만.
- **수동 → 자동** (`:149-152`, `:159-160`, `:188`): STOP에서 시작, 첫 기동은 기동 버튼 재입력 + 푸셔 원점 필요.

## 7. 분류 순서와 제품 추적 가정 — `40_FB_SortConveyor.st:213-243`, `:274-287`

순서 (RUN_FWD에서만):
1. `SEN_ENTRY` **상승 에지** 스캔에 `SEN_TYPE_B` 값을 기억한다(`FlagB := SEN_TYPE_B`, `:215-217`).
2. `SEN_DIVERT` **상승 에지**:
   - 기억이 B → 그 스캔에 바로 SORT_PUSH: **벨트 정지(MC_FWD FALSE) + SOL_PUSH ON** (`:218-220`, `:291`, `:297`).
   - 기억이 A → FlagA, `SEN_DIVERT` **하강 에지**에서 CNT_A +1 (`:221-229`).
3. SORT_PUSH에서 `LS_PUSH_EXT` TRUE → CNT_B +1, SOL_PUSH OFF(후진 시작) (`:230-237`).
4. SORT_RETURN에서 `LS_PUSH_RET` TRUE → 벨트 재가동 (`:238-241`). 같은 방향 재가동은 지연 없음(`10_FB_MotorRevFwd.st:39`).

모두 **[확인]**.

### 추적 가정 (설비 모델이 지켜야 할 제약)

- **한 번에 1개만 추적한다.** 기억은 `FlagB` 1비트뿐이다(`:87`). 입구~분기 구간에 제품은 **최대 1개**.
  다음 제품의 입구 상승 에지가 언제부터 받아들여지는지는 앞 제품에 따라 다르다:
  - 앞 제품이 **A품**: 앞 제품의 분기 상승 에지보다 **엄격히 뒤**(최소 1 스캔). 같은 스캔이면 입구 쪽이 먼저 처리되어(`:215` 다음 `:218`) 기억이 덮어써진다. **[확인]**
  - 앞 제품이 **B품**: 분기 상승 에지 그 스캔부터 분류 중(SORT_PUSH → SORT_RETURN)이라 입구 에지를 받지 않는다(`:214`).
    **푸셔가 원점으로 돌아와 `LS_PUSH_RET` TRUE가 된 스캔 뒤**에 입구 상승 에지가 와야 한다. 그 전에 들어온 제품은 기억되지 않아 A품처럼 통과한다. **[확인]**
- **B품 판별은 입구 상승 에지 스캔의 값만 본다.** `SEN_TYPE_B`는 `SEN_ENTRY`가 켜지는 스캔에 이미 TRUE여야 한다(같은 스캔 또는 그 전부터). 늦게 켜지면 A품. **[확인]**
- **입구 에지는 RUN_FWD이고 분류 대기(SORT_IDLE)일 때만 받아들인다**(`:214-217`). STOP·수동·알람·푸셔 동작 중(벨트 정지) 입구에 들어온 제품은 기억되지 않는다 → 나중에 A품처럼 통과. 벨트가 멈춘 동안 입구 센서 위에 새 제품을 놓지 말 것. **[확인]** (STOP·수동·알람·푸셔 전진 중·후진 중 각각 확인)
- **분기 센서 위치 = 푸셔 위치.** B품은 분기 센서가 처음 켜지는 그 스캔에 벨트가 멈추므로, 그 자리에서 푸셔가 밀 수 있어야 한다.
  밀려난 제품은 `SEN_DIVERT`를 FALSE로 만들어야 한다(원본 테스트도 전진 리밋에서 분기 센서를 끔: PLC 저장소 `test/test_01_normal_run.st:40-43`, 읽기 전용 참고).
- **각 센서는 제품 사이에 최소 1 스캔 OFF가 있어야** 에지가 생긴다(`:120-122` R_TRIG/F_TRIG). 붙어 있는 두 제품은 한 개로 보인다.
- **입구 걸림 타이머는 벨트 움직임이 아니라 STATE로 돈다**(`:125`). 푸셔 동작으로 벨트가 멈춘 동안에도 STATE는 RUN_FWD라 계속 잰다.
  제품은 RUN_FWD 동안 입구 센서를 5 s 안에 벗어나야 한다(분류 대기 시간 포함). **[확인]**
- **정지·알람·수동·역회전 때 기억**(`:192-202`, `:278-284`):
  - STOP: 기억 유지. 재기동 시 B품이 분기 센서 위에 그대로 있으면 그 스캔에 바로 다시 민다(벨트는 정지 유지, `:192-195`). **[확인]**
  - ALARM·MANUAL: 기억 삭제(`:281-284`, 이유는 `:274-277` 주석: 사람이 제품을 만졌을 수 있으므로). 알람·수동 전에 입구를 지난 B품은 리셋·자동 복귀·재기동 후 **A품처럼 통과한다. 이것은 PLC 원본의 동작이다** — JS에서 고치거나 테스트에서 B 배출을 기대하지 말 것. **[확인]** (알람, 수동 각각)
  - RUN_REV 진입: 기억 삭제(`:201-202`). **[원문]**

### 시간 값 — 원문 상수 vs 설비 모델이 정할 값

| 값 | 출처 | 비고 |
|---|---|---|
| 스캔 10 ms | `src/Config.st:7` | 원문 |
| T_RESTART 500 ms | `40_FB_SortConveyor.st:71` | 원문 |
| T_JAM 5 s | `40_FB_SortConveyor.st:72` | 원문, 입구 센서 연속 ON 한계 |
| T_PUSH 2 s | `40_FB_SortConveyor.st:73` | 원문, 푸셔 한 방향 동작 한계 |
| 푸셔 행정 200 ms (스캔마다 1/20) | PLC 저장소 `test/lib/20_FB_CylinderSim.st:3-4` | **참고값**(시험용 설비 모델). 2 s보다 짧기만 하면 됨 |
| 벨트 속도, 센서 위치, 상자 크기·간격 | ST에 없음 | **설비 모델이 정할 값.** 위 추적 가정과 T_JAM을 지키는 범위에서 |

## 8. 브리지 API — `plc/plc-bridge.js`

```js
import { createPlc, INPUTS, OUTPUTS } from '<경로>/plc/plc-bridge.js';
const plc = await createPlc();   // 새 인스턴스(메모리 따로), 전원 투입 상태
plc.setInputs({ PB_STOP: true, EMG_STOP: true, OL_OK: true, SS_AUTO: true, LS_PUSH_RET: true });
plc.scan();                      // 1 스캔 = 10 ms
plc.getOutputs();  // { MC_FWD, MC_REV, SOL_PUSH, LAMP_RUN, LAMP_ALARM, BUZZER, LAMP_AUTO: bool, ALARM_CODE: number }
plc.getState();    // { STATE, CNT_A, CNT_B, scans, timeMs }
```

| 함수 | 설명 |
|---|---|
| `createPlc()` | WASM을 불러 새 PLC 인스턴스를 만든다(Promise). 여러 개 만들면 서로 독립. |
| `setInput(name, bool)` | 입력 하나 쓰기. 모르는 이름이면 예외. |
| `setInputs({name: bool, ...})` | 여러 입력 쓰기. |
| `getInput(name)`, `getInputs()` | 마지막으로 쓴 입력 값. |
| `scan(n = 1)` | n번 스캔. 각 스캔마다 가상 시간 +10 ms. |
| `getOutputs()` | 마지막 스캔 뒤의 출력 7개 + `ALARM_CODE`. |
| `getState()` | `STATE`, `CNT_A`, `CNT_B`, 지금까지 스캔 수 `scans`, 가상 시간 `timeMs`(= scans × 10). |
| `tickMs` | 태스크 주기(10). |
| `reset()` | 전원 재투입: 프로그램 초기화, 입력 모두 FALSE, 시간 0. 다시 b접점부터 써야 함. **[확인]** |
| `INPUTS`, `OUTPUTS` | 이름 배열(주소 순서). |

- 브라우저(vite)와 Node에서 같은 모듈을 import한다. WASM은 `build/wasm/plc.mjs` 안에 들어 있다(파일 하나).
- `build/wasm/plc.mjs`는 `npm run dev` / `npm run build` / `npm test` 때 먼저 만들어진다(`scripts/build_wasm.sh`).
- 브리지에는 제어 로직이 없다. 알람·카운트·상태는 모두 PLC가 낸 값이다.
