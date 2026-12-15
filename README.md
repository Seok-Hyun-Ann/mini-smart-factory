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

## 5. 출처

`src/`의 ST 파일 6개는 PLC 제어 포트폴리오 저장소(소형 분류 컨베이어 PLC 제어, 커밋 `7c0ceae`)의 `src/`와 **바이트 단위로 같습니다**(git blob 해시 동일). 이 저장소에서는 수정하지 않습니다.

- PLC 컴파일러: [MATIEC](https://github.com/beremiz/matiec) (커밋 `dd35fae`)
- WebAssembly 빌드: [emscripten](https://emscripten.org/)
- 3D: [three.js](https://threejs.org/)
