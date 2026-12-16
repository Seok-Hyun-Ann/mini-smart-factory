# Modbus 주소 표 · 통신 규약

OT 망의 주소·함수코드·폴링 주기·통신 끊김 동작·시간 모델을 정한다.
제어 로직은 `src/*.st`(원본 그대로)를 컴파일한 코드만 쓴다. 여기 있는 것은 전부
I/O 전송·설정이며 제어 판단이 아니다. 신호 이름과 뜻은 `plc/io-contract.md`를 따른다.

표기: **[확인]** = 스파이크에서 실제 프레임을 주고받아 확인, **[구현]** = 코드에 있으나 스파이크에서 발동/전송 안 함, **[계획]** = 아직 만들지 않음.

## 1. 노드와 역할 (퍼듀)

| 레벨 | 노드 | 역할 | 바인드 |
|---|---|---|---|
| 0 | 원격 I/O 국 (설비 시뮬레이터) | Modbus 서버. 현장 I/O를 보유 | `127.0.0.1:502` **[확인]** |
| 1 | PLC 런타임 | Modbus 마스터. 매 스캔 입력 읽고 출력 씀 | **고정 소스 포트 40502** **[확인]** |
| 1 | PLC HMI 서버 | 상태 읽기 전용 Modbus 서버 | `127.0.0.1:1502` **[확인]** |
| 2 | HMI / 화면 | HMI 서버의 클라이언트(설비 국이 폴해 브리지로 전달) | **[확인]** |
| - | 공격자 | I/O 국·HMI 서버에 직접 접속 | `127.0.0.1`만 허용 **[확인: A4]** |

- 저장소 공개 → 모든 서버는 **127.0.0.1에만** 바인드하고 공격 도구는 127.0.0.1만 대상으로 한다.
- 모든 프레임은 표준 Modbus/TCP(MBAP + PDU). 단위 ID = 1.

## 2. 원격 I/O 국 주소 표 (`127.0.0.1:502`, unit 1) [확인]

현장 I/O가 여기 모여 있다. 표의 인덱스는 `plc/plc-bridge.js`의 `INPUTS`·`OUTPUTS`
순서(= `src/PRG_Main.st` 주소 순서)와 1:1이다.

### 2-1. Discrete Inputs — FC2 읽기 **전용** (마스터는 못 씀)

%IX 15개. 주소 0..14. 센서 6개는 설비가, 버튼 9개는 운전원 패널이 정한다.
Modbus에 입력 쓰기 함수코드가 없으므로 공격자는 센서를 직접 위조할 수 없다(설계대로).

| 주소 | 신호 | %IX | 출처 |
|---|---|---|---|
| 0 | PB_START_FWD | 0.0 | 운전원 |
| 1 | PB_START_REV | 0.1 | 운전원 |
| 2 | PB_STOP | 0.2 | 운전원 (b) |
| 3 | EMG_STOP | 0.3 | 운전원 (b) |
| 4 | OL_OK | 0.4 | 설비 (과부하) (b) |
| 5 | PB_RESET | 0.5 | 운전원 |
| 6 | SEN_ENTRY | 0.6 | 설비 |
| 7 | SEN_TYPE_B | 0.7 | 설비 |
| 8 | SEN_DIVERT | 1.0 | 설비 |
| 9 | LS_PUSH_EXT | 1.1 | 설비 |
| 10 | LS_PUSH_RET | 1.2 | 설비 |
| 11 | SS_AUTO | 1.3 | 운전원 |
| 12 | PB_JOG_FWD | 1.4 | 운전원 |
| 13 | PB_JOG_REV | 1.5 | 운전원 |
| 14 | PB_PUSH_MAN | 1.6 | 운전원 |

### 2-2. Coils — FC1 읽기 / FC5·FC15 쓰기

%QX 7개. 주소 0..6. 마스터가 매 스캔 쓴다. 설비는 코일 0·1·2(MC_FWD·MC_REV·SOL_PUSH)로
움직인다. 공격자가 쓰면 마스터 쓰기와 경합한다(A2·A3의 표적).

| 주소 | 신호 | %QX |
|---|---|---|
| 0 | MC_FWD | 0.0 |
| 1 | MC_REV | 0.1 |
| 2 | SOL_PUSH | 0.2 |
| 3 | LAMP_RUN | 0.3 |
| 4 | LAMP_ALARM | 0.4 |
| 5 | BUZZER | 0.5 |
| 6 | LAMP_AUTO | 0.6 |

### 2-3. Holding Registers — FC3 읽기 / FC6·FC16 쓰기

| 주소 | 값 |
|---|---|
| 0 | ALARM_CODE (%QW1). 마스터가 매 스캔 FC6로 쓴다 |

## 3. PLC HMI 서버 (`127.0.0.1:1502`, unit 1) [확인]

상태 **읽기 전용** 서버. 설비 국이 HMI 클라이언트로 폴해 브리지로 화면에 전달한다. 공격자(A5 Denial of View)도 접속. 쓰기 함수코드 없음(읽기 전용). **PLC 프로세스의 단독 워커 스레드**에서 돌아 A5 폭주가 스캔을 멈추지 않는다(확인: A5에서 scansAcross>0, 물리 정상).

### 3-1. Input Registers — FC4 읽기 전용

| 주소 | 값 | 형 |
|---|---|---|
| 0 | STATE | INT (0·1·2·3·9) |
| 1 | CNT_A | UINT |
| 2 | CNT_B | UINT |
| 3 | ALARM_CODE | WORD |

### 3-2. Discrete Inputs — FC2 읽기 전용 (출력 상태 복사)

| 주소 | 신호 |
|---|---|
| 0..6 | MC_FWD·MC_REV·SOL_PUSH·LAMP_RUN·LAMP_ALARM·BUZZER·LAMP_AUTO |

쓰기 함수코드는 열지 않는다(상태 전용).

## 4. 함수코드

서버는 표준 1·2·3·4·5·6·15·16을 모두 처리한다(`ot/server/modbus.js`, 직접 구현). **[확인]**
잘못된 주소·수량은 예외 응답(코드 2·3)으로 돌려준다.

| 코드 | 쓰임 (스파이크) |
|---|---|
| 2 Read Discrete Inputs | 마스터가 15 입력 읽기 **[확인]**. 공격자 폭주(A4) **[확인]** |
| 15 Write Multiple Coils | 마스터가 7 출력 쓰기 **[확인]** |
| 6 Write Single Register | 마스터가 ALARM_CODE 쓰기 **[확인]** |
| 1·3·4·5·16 | 서버에 구현됨, 스파이크에서 미전송. HMI·공격(A2·A3 FC5/FC15)에서 사용 예정 **[구현]** |

잘못된 주소·수량에 예외 응답(코드 2·3)을 돌려준다 **[확인]**.

**프레임 견고화(A4 전 하드닝, 검토 반영).** **[확인]**
- MBAP 길이 필드가 2..254(단위ID+PDU≤253) 밖이면 즉시 거부하고 그 소켓을 끊는다(폭주가 거대한 길이로 큰 프레임을 버퍼링하지 못하게). `splitAdus`가 `error`를 반환, 서버가 소켓 destroy.
- MBAP 프로토콜ID가 0이 아니면 프레임을 버린다(Modbus/TCP 아님).
- FC15/16은 선언한 바이트 수가 수량과 맞고 실제로 그 바이트가 있는지 검사해, 잘린 다중 쓰기를 전(全)-0 코일로 조용히 받아들이지 않고 예외(코드 3)로 돌려준다.

## 5. 폴링 주기

- **테스트 모드**: 스캔 1회(10 ms)마다 I/O 1왕복 — **FC2로 15 입력 읽기 → 스캔 → FC15로 7 코일 + FC6로 ALARM_CODE 쓰기.** 순서대로 await. **[확인]**
- **실행 모드**: I/O 리프레시가 **스캔과 분리된 별도 작업**이다(7절). **약 10 ms마다 1왕복**으로 페이싱(1 cycle = FC2 입력 읽기 + FC15 코일 쓰기 + FC6 알람 쓰기), 한 번에 트랜잭션 하나. 스캔은 I/O를 기다리지 않는다. 측정: **약 100 cycle/s = 약 300 Modbus req/s**(FC2 ~100/s, FC15 ~100/s, FC6 ~100/s). 빈도 규칙의 정상 기준선이다. **[확인]**
- 폴 타임아웃(실행 모드): 50 ms. 트랜잭션 ID로 응답을 맞추고, 타임아웃 뒤 늦게 온 응답은 버린다(묵은 입력을 새 값으로 받지 않게). **[확인]**

## 6. 통신 끊김 시 PLC I/O 계층 동작 (제어 로직 아님, ST 그대로)

- **마지막 입력 유지(freeze-last).** 폴이 타임아웃/실패하면 **마지막으로 성공한 입력 이미지**를 그대로 쓰고 스캔은 계속 돈다. 격리 구조 실행 모드 재측정(A4 4 s 폭주 ×3): 폴 실패 readFails≈37/회, 입력 이미지가 폭주 내내(≈4 s) 묶임, 알람 없이 STATE=RUN_FWD 유지(벨트 코일이 묵은 값으로 계속 ON). 그 사이 들어온 상자는 PLC가 센서 에지를 못 봐 **분류·카운트 안 됨(센서 놓침)** — A4 시나리오의 입력 갱신 지연·센서 놓침과 일치. **[확인]**
- **첫 스캔 보류.** **첫 성공 읽기 전에는 스캔하지 않는다.** 전원 투입 시 모든 입력 FALSE 이미지로 스캔하면 b접점(EMG_STOP·OL_OK) 때문에 1스캔에 비상정지·과부하가 래치되기 때문(`plc/io-contract.md` 1절). 코드에 있으나 스파이크에서는 서버가 항상 먼저 떠 있어 발동하지 않았다. **[구현]**
- 이 두 가지는 원격 I/O의 흔한 기본 설정이며 I/O 계층(`ot/server/plc-link.js` = 테스트 모드, 실행 모드는 스캔·I/O 분리 루프)에 있다. ST·브리지는 건드리지 않는다.

## 7. 시간 모델

- **실행 모드**: 설비(원격 I/O 국)는 **벽시계**로 돈다 — 매 서비스마다 경과한 실제 시간을 10 ms 서브스텝으로 전진시켜(빔 교차를 건너뛰지 않게) 마지막 코일로 움직인다. PLC는 **자체 10 ms 클럭**(performance.now 기반)으로 스캔하며 폴에 블로킹되지 않는다. *설비를 벽시계로 두는 것은 모델링 선택이며 README에 밝힌다.*
- **폭주 표적 격리(핵심).** 네 개의 실행 맥락을 나눈다: 설비 프로세스 = 메인(물리+브리지+HMI 클라이언트) + **:502 Modbus 서버 단독 워커 스레드**; PLC 프로세스 = 메인(스캔+마스터) + **:1502 HMI 서버 단독 워커 스레드**. 워커와 메인은 SharedArrayBuffer로 통신(쓰는 주체별 1워드 원자 저장). A4(:502 폭주)는 :502 워커만, A5(:1502 폭주)는 :1502 워커만 포화 → 물리는 벽시계로 계속 돌고 3D 뷰도 계속 갱신된다. **[확인]**: A4에서 plantRate≈1.0·뷰 생존, A5에서 물리 정상·스캔 계속·HMI 패널만 멈춤(Denial of View). 스파이크의 "물리가 같이 굶는" 한계를 이 격리가 해소했다. **[확인]**
- **테스트 모드**: 단일 프로세스, 하나의 가상 시계. 틱마다 **read(FC2) → scan → write(FC15·FC6) → 설비 10 ms 전진** 순서로 매 Modbus 왕복을 await한다. 벽시계 타이머가 없어 결정적이다(실제 loopback 소켓으로 모든 프레임이 오가도). **[확인]**

## 8. 실행/테스트 모드 API

### 8-1. 실행 모드 — `npm run ot` (런처 `ot/launch.mjs`)

WASM 빌드 → PLC 프로세스(`ot/server/plc-runtime.mjs`) + 설비 국 프로세스(`ot/server/station-runtime.mjs`) + 공격자 노드(`ot/attack/runtime.mjs`, 브리지 ws 클라이언트) + vite를 띄운다. npm이 신호 없이 죽어도(백그라운드 실행 등) 런처가 부모·조부모 PID를 감시해 전부 정리한다. Ctrl+C로 전부 종료. 화면: `http://localhost:5173/?mode=modbus`. **[확인]**
- `plc-runtime.mjs --station 502 --hmi 1502 [--timeout 50] [--log <csv>] [--stats <json>] [--src-port 40502] [--hmi-pcap <path>]`.
- `station-runtime.mjs --port 502 --hmi 1502 --ws 8502 [--pcap <path>] [--plc-src 40502] [--no-detect]`.
- **탐지기는 설비 국(Level 0)에서 돈다** — 브라우저는 버튼만 누른다. 탐지기는 두 스트림만 먹는다: :502 워커가 **쓰기 FC 프레임만** 메인으로 넘긴 것(A4 읽기 폭주는 안 넘어옴)과, HMI 클라이언트가 폴할 때의 `observeTags`. 알림은 브리지로 브로드캐스트(`type:'alert'`, `rule`이 최상위). 공격자 노드는 별도 프로세스로 브리지에 붙어 `{type:'attack',id}`를 받아 `ATTACKS[id].runLive`를 **실제 :502**에 자기 연결(자기 소스 포트)로 돌리고 상태를 알린다(루프백만). **[확인]**: `npm run ot`에서 A2 버튼 → NET·PROC 알림이 브리지로 흐름(`verify-launcher-a2.mjs`).

### 8-2. 테스트 모드 — 결정적 단일 프로세스 라이브러리(`ot/server/`)

- `createIoStation({ plant?, recorder?, host? })` → `{ listen(port), close(), stepPlant(), setOperator(n,v), latestCoils(), port, store }`. 동기 물리(테스트·결정성용). 틱: `await link.cycle(); station.stepPlant();`.
- `createMaster({ unitId?, defaultTimeoutMs?, recorder?, localPort? })` → `connect(port,host?)`, `readDiscreteInputs`, `readInputRegisters`, `writeMultipleCoils`, `writeSingleRegister`, 그 외 FC. `localPort`로 소스 포트 고정.
- `createPlcLink({ plc, master, pollTimeoutMs? })` → `cycle()`(1 스캔 왕복), `metrics`.

### 8-3. WebSocket 브리지 (`ws://127.0.0.1:8502`)

브라우저는 보기·조작만. 설비 국 메인에서 돈다. 메시지 형식:
- 브리지→브라우저(~20 Hz): `{type:'state', field:{inputs,coils}, plant:{…snapshot…,beltTravel}, plc:{inputs,outputs,link,state}}`. `plc.link = {readFails, staleMs, maxStaleMs, lastLatencyMs}` = PLC의 :502 폴 상태(뷰의 폴 지연/끊김 표시용, A4). A5(HMI 폭주) 땐 plc 블록 전체가 프리즈(scans·link 포함)되고 field/plant는 계속 갱신 → 뷰가 A5를 잡는 신호. **[확인]**
- 브라우저→브리지: `{type:'setOperator',name,value}`·`{type:'setFault',name,value}`(name: overload·cylinderStuck·sensorEntry)·`{type:'spawnBox',box}`.
- **공격 버튼**: 브라우저→브리지 `{type:'attack',id}` / `{type:'attack-stop',id}`. 브리지→브라우저 상태(공격자 노드가 보냄) `{type:'attack',id,status:'started'|'stopped'|'error',technique?,tMs?,message?}`. **[확인]**
- **탐지 알림**: 브리지→브라우저, `rule`이 최상위인 객체 `{type:'alert',rule,attack,technique,severity,kind,name,detail,tMs,srcPort?,fc?,addr?,coil?,commanded?,actual?}`(`createDetector`의 `onAlert`가 그대로 브로드캐스트). **[확인]**
- `bridge.on(type,fn)`·`bridge.broadcast(msg)`: 코어가 아닌 메시지는 인-프로세스 핸들러 호출 + 다른 클라이언트로 중계.

### 8-4. 탐지 입력 소스(실행 모드) — PROC-COIL-MISMATCH

- **`commanded` = PLC가 명령한 출력**(HMI :1502의 FC2 15..21, 스캔 출력). **`actual` = 설비 국이 지금 들고 있는 코일**(SAB의 라이브 코일, `stationReadCoils`). 둘 다 Level 0에서 관측 가능한 실제 OT 신호이며 **시뮬레이터 그라운드트루스(상자 유무·색) 아님**. **[확인]**
- **PLC 측 FC1 되읽기는 쓰지 않는다(시도 후 기각).** PLC가 FC15 쓰기 직후 FC1로 되읽으면 **자기가 쓴 값**을 읽는다 — 공격자는 PLC 사이클 사이 틈에서 코일을 뒤집으므로, 되읽기는 그 틈을 못 본다. 실측: FC1 되읽기 방식에서 A2 PROC가 발동 안 함. 명령값 vs 설비 라이브 코일로 바꾸니 발동(설비가 공격자 강제값을 대부분 샘플에서 들고 있음). **[확인]**
- **A2 지속 시**: PLC는 (묶이지 않은 입력으로) 계속 정상 명령, 설비 코일은 공격자 강제값 → 지속 불일치 → 3회 연속에서 발동. **정상 운전(기동/정지·A/B 상자 밀기 전이 13 s)에서 오탐 0.** **[확인]**
- **A4가 PROC를 오발동시키지 않음**: 폭주로 읽기가 막히면 freeze-last로 **입력 이미지가 묶여 PLC 명령이 안 바뀌고**, 설비 코일도 묶여 commanded==actual → 불일치 없음. 실측 A4(readFails≈57, stale≈4.7 s, 폭주 중 상자 투입)에서 알림 0. A4는 A4로 남는다. **[확인]**

### 8-5. 탐지 입력 소스(실행 모드) — 읽기 기반 공격(A1·A4·A5)

읽기 폭주를 격리한 채 탐지하려고, 두 서버 워커가 **윈도우당 요약 1개**를 메인으로 올린다(프레임 전수 전달 아님 → 폭주와 무관). 계약:
- 매 windowMs(100 ms) `{type:'traffic', server, windowMs, bySource}`. `server`='station'|'hmi'. `bySource[srcPort] = {req, reads, writes, distinctReadAddrs, exceptions}`, 윈도우 끝 리셋. 메인이 `detector.observeTraffic(msg)`로 전달. **[확인]**
- :502(station)는 같은 프로세스라 설비 국 메인이 직접 받는다. :1502(hmi) 요약은 PLC 메인이 받아 **런처 IPC로 설비 국에 릴레이**한다(launch.mjs·capture.mjs). Modbus가 아니라 Node IPC라 A5 폭주 중에도 탐지기에 도달한다. **[확인]**: 릴레이로 3 s에 26개 수신, 샘플 `{server:'hmi',bySource:{60481:{req:2,reads:2,writes:0,distinctReadAddrs:1,exceptions:0}}}`.
- 쓰기 프레임 개별 전달(NET-UNAUTH-WRITE·A3용 frame)은 그대로 유지. 규칙(NET-FLOOD 등)은 `ot/detect`에 있다. PROC 규칙은 `observeTags`에 함께 오는 `link.staleMs`(PLC :502 폴 지연)가 크면 억제한다 — A4가 A2로 오탐되지 않게(PLC 쓰기가 굶어 field 코일이 명령보다 늦는 경우).

## 9. 패킷 기록 (pcap)

- recorder(`createPcapRecorder`)가 주고받은 ADU를 모아 **표준 pcap**으로 재구성한다: Ethernet + IPv4 + TCP, 체크섬·시퀀스·연결별 핸드셰이크 포함. **응용 계층에서 재구성한 프레임**(실선 캡처 아님) — README에 밝힌다. 서버 포트는 `serverPort` 인자로 받는다(기본 502; HMI는 1502) — 어느 쪽이 서버인지 구분용. **[확인]**
- **기록 위치: 폭주 표적 워커에 붙인다.** 서버 워커는 접속한 모든 클라이언트(PLC + 공격자)의 프레임을 다 보므로 공격 pcap을 만들 수 있다. A4(요청 폭주)는 I/O 국(:502)에 → `station-runtime.mjs --pcap <path>`. A5(Denial of View)는 PLC HMI(:1502)에 → `plc-runtime.mjs --hmi-pcap <path>`(완료기준 4, 공격 1회마다 pcap). 각 pcap은 자기 서버 포트로 프레이밍한다. **[확인]**: A5 pcap이 tcpdump로 열리고 서버 측이 :1502로 보이며 체크섬 오류 0.
- 폭주 중 메모리/디스크 폭주를 막으려 **스트리밍·상한 기록기** `createPcapStream({path,maxPackets,maxBytes})`가 프레임을 즉시 디스크에 쓰고 상한에서 멈춘다(`capped`). 버퍼형 `createPcapRecorder().write(path)`는 테스트용. **[확인]**
- **DoS pcap은 상한에서 잘린다(의도된 동작).** A4(:502)·A5(:1502) 폭주는 4 s 창 안에 상한(20만 패킷)에 닿는다. 효과·탐지는 창 안에서 다 드러나므로 상한을 유지하고, 데이터셋 `meta.json`의 `pcap.*.capped: true`로 표시한다(`<pcap>.meta.json` 부가 파일에서 읽음). **[확인]**
- 검증: WSL `tcpdump -r <파일> -nn -v -X`로 열리고, 모든 체크섬 `(correct)`, TCP 포트 502, 페이로드가 Modbus/TCP ADU로 보인다. tcpdump에는 Modbus 디섹터가 없어 포트·바이트까지만 보인다(WSL에 tshark 없음). **[확인]**
