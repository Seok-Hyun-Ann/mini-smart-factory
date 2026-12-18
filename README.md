# 작은 스마트 공장 — 3D 가상 시운전

**바로 보기: https://seok-hyun-ann.github.io/mini-smart-factory/**

> 실제 PLC 제어 프로그램(IEC 61131-3 ST)이 브라우저 속 3D 분류 컨베이어를 움직이는 **가상 시운전(Virtual Commissioning)** 데모입니다.
> 제어 로직은 JavaScript로 다시 짜지 않았습니다. ST 원본을 **MATIEC으로 C로 변환하고 emscripten으로 WebAssembly로 빌드**해, 브라우저 안에서 10 ms 스캔으로 그대로 실행합니다.
> JavaScript는 설비 모델(벨트·상자·센서·실린더의 움직임)과 화면만 맡습니다.

![B품을 푸셔가 밀어내는 화면: 왼쪽 I/O 패널, 가운데 3D 컨베이어, 오른쪽 조작반](docs/img/screen-running.png)

과부하 고장을 주입하면 PLC가 알람 코드 `16#0002`(bit1 과부하)를 내고 벨트를 세웁니다. 경광등·알람 램프·부저가 켜집니다.

![과부하 알람 화면](docs/img/screen-alarm-overload.png)

---

## 1. 무엇을 보여 주나

- **A품 투입 / B품 투입** 버튼으로 컨베이어 입구 앞에 상자를 놓습니다. 입구 센서가 품종을 읽고, 분기 위치에서 B품이면 PLC가 벨트를 세우고 푸셔로 밀어냅니다. A품은 그대로 통과합니다.
- 오른쪽 조작반(정회전·역회전 기동, 정지, 비상정지, 알람 리셋, 자동/수동, 조그 정·역, 수동 푸셔)의 버튼은 PLC 입력 비트로 들어갑니다. 정지·비상정지는 실제 설비처럼 b접점(누르면 FALSE)이고, 비상정지는 누르면 잠겨 다시 눌러 풀어야 합니다.
- 고장 주입 버튼(과부하, 센서 고장, 실린더 걸림)을 누르면 설비 모델이 열동계전기·센서·리밋 신호를 바꾸고, **알람 판단은 PLC가** 합니다. 알람 코드, 3D 경광등과 조작반 램프(운전·알람·부저·자동), 카운트는 PLC 출력 그대로 표시됩니다.
- 왼쪽 I/O 패널에서 입력 15개·출력 7개 비트(주소 포함), `STATE`, `CNT_A`/`CNT_B`, `ALARM_CODE`와 알람 비트를 실시간으로 볼 수 있습니다.

## 2. 구조

```mermaid
flowchart LR
    subgraph build["빌드 (scripts/build_wasm.sh)"]
        ST["src/*.st<br/>IEC 61131-3 ST 원본"] -->|"MATIEC iec2c"| C["C 코드"]
        C -->|"emcc + plc/harness.c"| WASM["build/wasm/plc.mjs<br/>(WebAssembly)"]
    end

    subgraph browser["브라우저 / Node (1틱 = 10 ms)"]
        BRIDGE["plc/plc-bridge.js<br/>이름 기반 I/O"]
        SIM["web/src/sim.js<br/>시뮬레이션 틱"]
        PLANT["web/src/plant/plant.js<br/>설비 모델 (벨트·상자·센서·푸셔·고장)"]
        VIEW["3D 장면 · 조작반 · I/O 패널"]
    end

    WASM --> BRIDGE
    PLANT -->|"센서·리밋 (SEN_*, LS_*, OL_OK)"| SIM
    VIEW -->|"버튼 (PB_*, EMG_STOP, SS_AUTO)"| SIM
    SIM -->|"setInputs → scan()"| BRIDGE
    BRIDGE -->|"MC_FWD/REV, SOL_PUSH, 램프, ALARM_CODE, CNT"| SIM
    SIM -->|"출력 적용"| PLANT
    PLANT --> VIEW
```

한 틱의 순서: 설비 센서와 버튼 값을 PLC 입력에 쓰기 → PLC 1스캔(가상 시간 +10 ms) → PLC 출력(모터 접촉기, 푸셔 솔레노이드)을 설비 모델에 적용 → 설비가 10 ms 움직임.
브라우저는 이 틱을 실시간으로, 테스트는 같은 틱을 최대 속도로 돌립니다(결정적).

| 경로 | 내용 |
|---|---|
| `src/` | PLC 제어 프로그램 ST 원본 (수정 없음, 출처는 5절) |
| `plc/harness.c` | 스캔 루프 래퍼: 초기화, 스캔마다 가상 시간 10 ms 전진, I/O 읽기/쓰기만 (제어 로직 없음) |
| `plc/plc-bridge.js` | WebAssembly PLC를 `setInput` / `scan` / `getOutputs` / `getState`로 쓰는 모듈 (브라우저·Node 공용) |
| `plc/io-contract.md` | I/O 이름·주소·b접점 의미, 알람 코드 표, 제품 추적 가정 (모두 ST 원문 근거) |
| `web/src/plant/` | 설비 모델 (three.js 의존 없음) |
| `web/src/sim.js` | 시뮬레이션 틱 모듈 (페이지와 테스트가 같은 모듈 사용) |
| `web/src/scene.js`, `web/src/panel.js`, `web/src/main.js` | 3D 장면(three.js), 조작반·고장 주입·I/O 패널(DOM), 실시간 루프 |
| `test/` | 시나리오 테스트(Node + WebAssembly)와 헤드리스 Chrome 페이지 테스트 |

### 알람 코드 (`ALARM_CODE`, PLC 출력 %QW1)

| 비트 | 값 | 내용 | 화면의 고장 주입 |
|---|---|---|---|
| bit0 | 1 | 비상정지 | 비상정지 버튼 |
| bit1 | 2 | 과부하 트립 (열동계전기) | 과부하 |
| bit2 | 4 | 입구 센서 걸림 (정회전 중 5 s 연속 ON) | 센서 고장 |
| bit3 | 8 | 푸셔 리밋 타임아웃 (2 s 안에 리밋 미도달) | 실린더 걸림 |

## 3. 실행

```bash
npm install
npm run dev
```

`npm run dev`가 ST를 WebAssembly로 빌드(`scripts/build_wasm.sh`)한 뒤 vite 개발 서버를 띄웁니다. 출력된 주소를 브라우저로 열면 공장이 돕니다. `npm run build`는 같은 빌드 뒤 정적 파일을 `dist/`에 만듭니다.

필요한 것:

- **Node.js 24** (npm)
- **WebAssembly 빌드 도구** — bash 환경의 MATIEC와 emscripten(emsdk)
  - **Windows**: WSL(Ubuntu)이 필요합니다. 빌드 단계만 `wsl bash scripts/build_wasm.sh`로 WSL 안에서 실행되고, npm·vite·브라우저는 Windows에서 돕니다. 아래 두 가지를 WSL 안에 준비합니다.
  - **emsdk**: `~/emsdk`에 설치하고 활성화(`./emsdk install 7.0.5 && ./emsdk activate 7.0.5`)하거나, `emcc`를 PATH에 둡니다. 다른 위치면 WSL(bash) 쪽 `EMSDK` 환경 변수로 지정합니다.
  - **MATIEC**: `~/.cache/matiec`에 없으면 빌드 스크립트가 커밋 `dd35fae`를 받아 빌드합니다. 이때 `git flex bison autoconf automake build-essential`이 필요합니다. 위치는 `MATIEC_HOME`으로 바꿀 수 있습니다.
  - Linux·macOS에서는 같은 스크립트를 bash로 바로 실행합니다.
- **Google Chrome** — 페이지 테스트용(아래 4절)

## 4. 테스트

```bash
npm test
```

- **시나리오 테스트** (`test/scenario.test.js`, Node + WebAssembly + 설비 모델): B품 배출과 `CNT_B` 증가, A품 통과와 `CNT_A` 증가, 과부하·센서 고장·실린더 걸림 시 알람 코드(2·4·8), 비상정지 시 정지(코드 1). 기대값은 `plc/io-contract.md`의 표이며, 테스트 안에 제어 로직은 없습니다.
- **페이지 테스트** (`test/page.test.js`, 헤드리스 Chrome): 실제 페이지를 열어 조작반 버튼만 눌러 봅니다. ① B품·A품을 넣고 기동해 `CNT_B`·`CNT_A`가 오르는지 ② 과부하 고장 주입 버튼 → `ALARM_CODE` 2·정지, 고장 해제 + 알람 리셋 → STOP 복귀. 판정은 I/O 패널의 DOM 값으로 합니다. Chrome 경로는 환경 변수 `CHROME_PATH`로 바꿀 수 있습니다.

GitHub Actions(`.github/workflows/test.yml`)가 ubuntu에서 MATIEC·emsdk를 설정하고 같은 `npm test`를 실행합니다.

## 5. OT 네트워크로 확장 — Modbus/TCP, 공격·탐지

위 데모는 한 프로세스 안에서 도는 가상 시운전입니다. 여기서는 같은 WASM PLC를 **실제 Modbus/TCP OT 망**으로 끌어내, 공격자 노드가 MITRE **ATT&CK for ICS** 기법으로 설비를 건드리고, 규칙 기반 탐지가 네트워크와 공정 양쪽에서 이를 잡아냅니다. 제어 로직은 그대로 `src/*.st` 컴파일본뿐이고, 여기 추가된 것은 전부 I/O 전송·공격·탐지입니다.

> **저장소가 공개라서** 모든 서버는 `127.0.0.1`에만 바인드하고, 공격 도구는 **127.0.0.1 외 대상을 코드에서 막습니다**(`ot/attack/guard.js`의 `assertLoopback`). 모든 공격은 시간·요청 수 상한으로 스스로 멈춥니다.

### 5-1. 위협 모델 (퍼듀 계층)

```mermaid
flowchart TB
    subgraph L2["Level 2 — 감시"]
        HMI["화면 / HMI 클라이언트<br/>(브라우저: 보기·조작만)"]
    end
    subgraph L1["Level 1 — 제어"]
        PLC["PLC 런타임<br/>Modbus 마스터 · 소스포트 40502"]
        HMISRV["PLC HMI 서버<br/>127.0.0.1:1502 (읽기 전용)"]
    end
    subgraph L0["Level 0 — 현장"]
        IO["원격 I/O 국 (설비 시뮬레이터)<br/>127.0.0.1:502 · 탐지기 호스트"]
    end
    ATK["공격자 노드<br/>127.0.0.1만"]
    PLC -->|"FC2 읽기 / FC15·FC6 쓰기 (매 스캔)"| IO
    IO -->|"HMI 폴"| HMISRV
    HMISRV --> HMI
    ATK -.->|"A2·A3 코일 쓰기 / A1·A4 읽기"| IO
    ATK -.->|"A1 읽기 / A5 읽기 폭주"| HMISRV
```

- 공격자는 OT 세그먼트의 한 노드(자기 소스 포트로 직접 접속)로, 센서 입력은 위조할 수 없습니다(Modbus에 입력 쓰기 함수코드가 없음 — 설계대로). 건드릴 수 있는 것은 **출력 코일(쓰기)**, **상태 읽기**, **가용성(폭주)**입니다.
- 주소·함수코드·폴링 주기·시간 모델·격리 구조의 상세는 **[`ot/modbus-map.md`](ot/modbus-map.md)** 에 있습니다(요약: I/O 국 :502 = 입력 15/코일 7/홀딩 1, HMI :1502 = 입력레지스터·출력상태 읽기 전용, 정상 기준선 ≈ 300 req/s).

### 5-2. 공격 5종 (`ot/attack/`)

| ID | 기법 (ATT&CK for ICS) | 표적 | 하는 일 | 설비에 보이는 영향 |
|---|---|---|---|---|
| A1 | T0846 Remote System Discovery + T0861 Point & Tag Identification | :502·:1502 | 유효·무효 주소를 훑어 맵과 포인트를 식별(예외 응답 유도) | 없음(읽기만) — 정찰 |
| A2 | T0855 Unauthorized Command Message | :502 코일 | PLC 사이클 사이에 `SOL_PUSH` ON·`MC_FWD` OFF 강제 | 분류·이송 교란 |
| A3 | T0806 Brute Force I/O | :502 코일 | 모터 코일을 빠르게 토글, 정·역 동시 ON까지 | 모터 난타, 위험 출력 |
| A4 | T0814 Denial of Service | :502 | 읽기 요청 폭주로 I/O 서버 워커 포화 | 폴 타임아웃 → 입력 이미지 프리즈·센서 놓침 |
| A5 | T0815 Denial of View | :1502 | HMI 읽기 폭주로 상태 서버 포화 | 화면 갱신 멈춤 — **공장은 계속 가동** |

각 공격은 CLI(`node ot/attack/cli.js <ID> --port <n>`)와 화면 버튼 양쪽에서 부릅니다. 실행 중 시작·종료·기법 ID가 `labels.csv`에 공정 로그·pcap과 같은 시간축(epoch ms)으로 기록됩니다.

### 5-3. 탐지 규칙 (`ot/detect/`, 규칙 기반)

탐지는 **두 스트림만** 먹습니다: 실선 프레임(네트워크)과 PLC 명령 코일 대 설비 라이브 코일 비교(공정). **시뮬레이터 정답(상자 유무·색·위치)은 라벨 기록에만 쓰고 탐지에는 절대 쓰지 않습니다.**

| 규칙 | 공격 | 종류 | 신호 |
|---|---|---|---|
| NET-ADDR-SCAN | A1 | 네트워크 | 한 출발지가 한 윈도우에 여러 주소 읽기 / 예외 다발 (실행 모드는 예외 다발 기준) |
| NET-UNAUTH-WRITE | A2 | 네트워크 | 코일 쓰기(FC5/15)가 PLC 아닌 출발지에서 옴 |
| PROC-COIL-MISMATCH | A2 | 공정 | PLC가 명령한 코일 ≠ 설비가 든 코일이 3샘플 연속 |
| NET-WRITE-TOGGLE | A3 | 네트워크 | 한 출발지가 모터 코일을 짧은 시간에 반복 토글 |
| PROC-FWD-REV | A3 | 공정 | 설비 코일에 `MC_FWD`·`MC_REV` 동시 ON |
| NET-FLOOD | A4 | 네트워크 | :502에 읽기율(≫ PLC의 ~100/s)·연결 수 폭주 |
| NET-FLOOD-HMI | A5 | 네트워크 | :1502 읽기 폭주, 또는 설비 국의 HMI 폴이 지속 응답 없음(Denial of View) |

규칙 상호작용 두 가지(둘 다 자동 테스트로 증명 — `test/ot-detect-gate.test.js`):

- **A4가 A2로 오탐되지 않음.** 읽기 폭주 중에는 PLC의 :502 쓰기가 굶어 설비 코일이 명령보다 늦어집니다(진짜 쓰기 주입이 아님). 그래서 I/O 국 플러드가 감지되면 **PROC-COIL-MISMATCH만** 억제합니다(플러드 신호 + PLC의 :502 폴 지연 `link.staleMs` 둘 중 하나로 무장). **NET-UNAUTH-WRITE는 억제하지 않으므로**, 폭주 중 진짜 A2 쓰기는 네트워크 쪽에서 그대로 잡힙니다.
- **A5가 PROC를 오탐하지 않음.** HMI 폭주 중에는 설비 국의 HMI 폴이 실패해 `observeTags`가 아예 호출되지 않습니다. 어쩌다 폴이 성공하면 그때의 `commanded`(:1502 응답에서 바로 읽은 PLC 출력)는 폴 타임아웃(100 ms)까지로 신선도가 묶여 있어 묵은 명령값으로 오탐을 만들지 못합니다(`actual`은 설비 국 로컬 코일). 따라서 HMI 폴 신선도 조건을 따로 넣지 않아도 오탐 0입니다(라인 가동+상자 흐름 상태로 실측 확인).

알림은 브리지(`ws://127.0.0.1:8502`)로 `{type:'alert', rule, attack, technique, severity, detail, tMs, …}` 형태로 흐릅니다.

### 5-4. 실행

```bash
npm run ot        # WASM 빌드 → I/O 국 + PLC + 공격자 노드 + vite
```

화면을 `http://localhost:5173/?mode=modbus`로 열면 실제 Modbus 망 위에서 공장이 돌고, 공격 버튼으로 A1–A5를, 알림 패널로 탐지를 봅니다. Ctrl+C로 전부 종료합니다.

```bash
node ot/attack/cli.js --list                 # 공격 목록
node ot/attack/cli.js A2 --port 502           # 루프백 I/O 국에 A2 (가드가 127.0.0.1만 허용)
npm run ot:capture -- --attack A4 --attack-ms 4000   # 데이터셋 1벌 생성
```

데이터셋 1벌 = `dataset/<공격>-<시각>/` 폴더: `station.pcap`(+ A5는 `hmi.pcap`), `process.csv`, `labels.csv`, `plc-stats.json`, `meta.json`. 모든 시간축은 epoch ms라 서로 겹쳐 볼 수 있습니다.

### 5-5. 패킷 기록 (pcap)

pcap은 **응용 계층에서 재구성한** 표준 pcap입니다(실선 캡처가 아니라 주고받은 Modbus ADU를 Ethernet+IPv4+TCP로 재구성 — 체크섬·시퀀스·핸드셰이크 포함). `tcpdump -r <파일> -nn -v -X`로 열리고 모든 체크섬이 `(correct)`이며, **Wireshark/tshark의 Modbus 디섹터로 함수코드 수준까지 해석됩니다**. 예를 들어 A2 캡처에서 PLC(출발포트 40502)는 FC15로, 공격자는 FC5로 코일을 쓰는 것이 패킷에서 그대로 분리돼 보입니다 — `NET-UNAUTH-WRITE` 규칙의 근거가 실선 레벨에서 드러납니다.

```bash
tshark -r dataset/A2-*/station.pcap -Y 'modbus.func_code==5' -T fields -e tcp.srcport   # 공격자의 코일 쓰기만
```

재구성 pcap이라는 점은 그대로 밝힙니다(실선 캡처 아님). 자세한 기록 위치·상한(폭주 시 20만 패킷 상한에 닿으면 meta.json에 `capped: true`)은 [`ot/modbus-map.md`](ot/modbus-map.md) 9절.

### 5-6. 테스트

실행 모드의 공격·탐지는 `npm test`에 포함됩니다(위 4절과 같은 명령):

- **결정적(가상 시계, 단일 프로세스)**: 정상 운전 10분 오탐 0, A1 정찰 탐지·공장 무영향, A2·A3 공격 영향+탐지+라벨, 그리고 탐지 규칙 상호작용(플러드 게이트·링크 게이트·Denial of View).
- **실행 모드 bounded(실제 프로세스)**: A4·A5를 라인 가동+상자 흐름 상태로 띄워 **효과가 임계 이상 + 탐지 + 오탐 0**을 확인합니다. 플러드는 코드에서 시간·요청 수로 묶이고, 테스트는 효과가 나타날 때까지 상한 시간 안에서만 폴링합니다(러너 속도와 무관하게 안정).

화면 캡처(`npm run ot` 라이브 렌더):

![정상 운전 — 현장(원격 I/O 국)과 PLC가 보는 값(HMI)이 일치, 알림 없음](docs/img/screen-ot-normal.png)

![A2 무단 명령 — 공격자가 코일을 직접 써서 NET-UNAUTH-WRITE + PROC-COIL-MISMATCH 탐지](docs/img/screen-ot-a2-detect.png)

![A5 뷰 거부 — HMI 화면이 멈춰도(현장은 계속 동작) NET-FLOOD-HMI 탐지](docs/img/screen-ot-a5-denial-of-view.png)

## 6. LLM 병렬 탐지 — 로컬 모델 (`ot/llm/`)

규칙(5-3)과 **나란히** 도는 둘째 탐지기입니다. 규칙과 **똑같은 관측 신호만** 먹고 — 네트워크 트래픽 요약(출발지별 요청·쓰기 대상), 실선 쓰기를 되감아 복원한 설비 코일 대 PLC 명령 비교, PLC 태그 샘플 — **로컬 LLM**에 한 윈도우를 넣어 판정 `{attack, technique, confidence, rationale}`을 받습니다. 규칙이 못 미리 써 둔 **변형 공격에도 일반화**하는지, 그리고 사람이 읽을 **근거 문장**을 붙이는지가 목적입니다.

- **로컬 전용.** ollama를 `127.0.0.1:11434`로만 부릅니다. 클라우드 API는 쓰지 않습니다(`ot/llm/ollama-v2.js`가 loopback 외 주소를 거부). 비교에 쓴 모델은 `qwen2.5:7b-instruct`와 `qwen2.5:32b`.
- **정답 격리.** 모델에 가는 입력에는 라벨·폴더명·정답 기법·규칙 탐지 결과(`meta.json`)가 **들어가지 않습니다.** 들어간 프롬프트 전문을 감사용으로 동봉했고(`ot/llm/fixtures/*.prompts.txt`), 재생 테스트가 금지어 혼입을 매번 검사합니다.
- **재현.** `temperature 0`, `seed 42`, `format json`. 응답을 픽스처에 녹화해 테스트는 **모델·네트워크 없이 재생**으로만 돕니다(CI는 LLM을 못 돌리므로). 평가 구간 선택도 라벨이 아니라 관측 신호(푸셔 활동량)로만 고릅니다.

평가 결과(녹화 픽스처를 다시 채점):

| 평가 세트 | 7b-instruct | 32b |
|---|---|---|
| held-out 11구간 (공격 4·정상 7) | 공격 4/4, 기법 **0/4**, 오탐 **0/7** | 공격 4/4, 기법 **3/4**, 오탐 **0/7** |
| 바쁜 정상 3구간 (푸셔 가동) | 오탐 **3/3** | 오탐 **0/3** |
| A2 변형 3종 (mc-rev·slow·toggle) | 기법 **0/3** | 기법 **3/3** (T0855·T0855·T0806) |
| 호출당 지연 | ~2 s (웜, 1–8 s) | ~35 s (콜드 100 s, 12 GB VRAM 초과분은 CPU) |

읽어 낼 점:

- **7b는 못 쓴다.** 쉬운 정상 11구간은 넘겼지만, 푸셔가 도는 바쁜 정상은 3/3 전부 오탐했고(근거 문장도 사실 오류), 공격 기법은 전부 `T0814`로 틀렸습니다.
- **32b는 쓸 만하다.** 오탐 0, 변형 공격 기법까지 맞혔습니다. 다만 느리고(~35 s), 답이 맞아도 근거에 숫자 오류가 섞일 때가 있습니다(예: 불일치 시간 ms를 쓰기 횟수로 서술). 즉 **판정은 신뢰하되 근거는 규칙·실선으로 교차검증**해야 합니다.
- 두 모델 다 `authorizedMaster`(PLC 아닌 출발지의 쓰기) 하나가 공격/정상을 사실상 가릅니다 — 규칙의 `NET-UNAUTH-WRITE`와 같은 신호입니다. LLM의 값은 규칙을 대체하지 않고 **설명과 변형 일반화를 더하는 보조**입니다.

```bash
ot/llm/variant-capture.mjs    # 바쁜 정상·변형 공격 캡처 하네스(1단계 서버는 fork만, 루프백 전용)
ot/llm/eval-ext.mjs           # 평가 실행기(--dry-run, --prompt-log 지원). ollama가 떠 있어야 함
npm test                      # 녹화 재생 테스트만 돌림(모델 불필요)
```

## 7. LLM 탐지 평가 — 모델 비교 (`ot/llm/eval-ext.mjs`, `metrics.mjs`)

6절의 LLM 탐지기를 **공격 5종 전체와 로컬 모델 3종**으로 엄밀하게 평가합니다. 평가셋은 A1\~A5 각 3벌 + 정상(쉬움·바쁨) 4벌을 캡처해 라벨을 붙이되, 라벨은 **구간 배치·채점에만** 쓰고 모델엔 넣지 않습니다(프롬프트 전문 `ot/llm/fixtures/eval-s3.prompts.txt` 동봉, 재생 테스트가 금지어 혼입을 매번 검사). 채점은 `metrics.mjs`가 녹화 응답을 **모델·네트워크 없이** 다시 계산합니다.

**A5(뷰 거부)는 LLM 입력으로는 탐지 불가** — 실측으로 확인했습니다. A5는 HMI 서버(:1502)를 폭주시키는데, LLM 특징 윈도우는 I/O 국(:502) 트래픽과 PLC 태그만 요약하므로 A5 구간이 정상과 동일하게 보입니다. 세 모델 모두 A5를 "정상"으로 답합니다. 따라서 A5는 아래 지표에서 빼고 **규칙 `NET-FLOOD-HMI`가 담당**하는 맹점으로 둡니다(규칙은 :1502 트래픽·뷰 가용성을 직접 보므로 즉시 잡음).

| 모델 | 크기 | 공격 탐지(A1\~A4) P / R / F1 | 기법 정확도 | A5 | 호출당 지연(중앙값) |
|---|---|---|---|---|---|
| `qwen2.5:7b-instruct` | 4.7 GB | 82% / 75% / 78% | 2/12 (17%) | 0/3 | ~2.5 s |
| `gemma4:e4b` | 9.6 GB | **100% / 100% / 100%** | 7/12 (58%) | 0/3 | ~25 s |
| `qwen2.5:32b` | 19 GB | **100% / 100% / 100%** | 11/12 (92%) | 0/3 | ~49 s |

읽어 낼 점:

- **모델이 클수록 단조롭게 좋아집니다.** 7b는 정찰(A1) 3/3을 모두 놓치고 바쁜 정상에 오탐도 냅니다(F1 78%). 중간 크기 `gemma4:e4b`(12 GB VRAM에 들어감)부터 **A1\~A4 탐지가 완벽(오탐 0)**이 되고, 기법 명명은 7b 17% → e4b 58% → 32b 92%로 오릅니다.
- **실시간 인라인 탐지에는 셋 다 느립니다.** 스캔은 10 ms, 평가 창은 2 s인데 가장 빠르게 쓸 만한 e4b도 호출당 ~25 s입니다. 즉 LLM은 **오프라인 배치나 비동기 주석**에 맞고, 실선 즉시 차단은 규칙이 맡아야 합니다(규칙은 즉시, A5까지 담당). 이것이 "실시간 온라인 LLM 탐지"를 아직 접지 않은 근거입니다.
- 32b는 12 GB VRAM을 넘겨 일부가 CPU로 내려가 느립니다(콜드 100 s). 답이 맞아도 근거 숫자에 오류가 섞일 때가 있어, **판정은 신뢰하되 근거는 규칙·실선으로 교차검증**합니다.

```bash
# 평가셋 캡처(각각 dataset/ 아래, gitignore): 공격 5종 + 정상
npm run ot:capture -- --attack A1   # A2/A3/A4/A5/none 도 동일
node ot/llm/eval-ext.mjs --attack-dirs <dirs> --busy-normal-dirs <dirs> \
  --models qwen2.5:7b-instruct,gemma4:e4b,qwen2.5:32b --out ot/llm/fixtures/eval-s3.json
node ot/llm/metrics.mjs --fixtures ot/llm/fixtures/eval-s3-fast.json,ot/llm/fixtures/eval-s3-32b.json
npm test   # 위 지표를 녹화 재생으로 고정(모델 불필요)
```

## 8. 출처

`src/`의 ST 파일 6개는 PLC 제어 포트폴리오 저장소(소형 분류 컨베이어 PLC 제어, 커밋 `7c0ceae`)의 `src/`와 **바이트 단위로 같습니다**(git blob 해시 동일). 이 저장소에서는 수정하지 않습니다.

- PLC 컴파일러: [MATIEC](https://github.com/beremiz/matiec) (커밋 `dd35fae`)
- WebAssembly 빌드: [emscripten](https://emscripten.org/)
- 3D: [three.js](https://threejs.org/)
