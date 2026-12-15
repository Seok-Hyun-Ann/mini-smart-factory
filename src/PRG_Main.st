(* =====================================================================
   PRG_Main : I/O 주소 매핑 프로그램
   ---------------------------------------------------------------------
   - 실제 PLC의 입력(%IX)·출력(%QX/%QW) 주소를 FB_SortConveyor에 연결한다.
   - 제어 로직은 모두 FB 안에 있으므로, 다른 PLC로 옮길 때는
     이 파일의 주소만 해당 기종 주소로 바꾸면 된다.
   ===================================================================== *)
PROGRAM PRG_Main
VAR
    (* ----- 입력 ----- *)
    PB_START_FWD AT %IX0.0 : BOOL;  (* 정회전 기동 (a) *)
    PB_START_REV AT %IX0.1 : BOOL;  (* 역회전 기동 (a) *)
    PB_STOP      AT %IX0.2 : BOOL;  (* 정지 (b) *)
    EMG_STOP     AT %IX0.3 : BOOL;  (* 비상정지 (b) *)
    OL_OK        AT %IX0.4 : BOOL;  (* 열동계전기 95-96 (b) *)
    PB_RESET     AT %IX0.5 : BOOL;  (* 알람 리셋 (a) *)
    SEN_ENTRY    AT %IX0.6 : BOOL;  (* 입구 제품 감지 *)
    SEN_TYPE_B   AT %IX0.7 : BOOL;  (* B품 판별 *)
    SEN_DIVERT   AT %IX1.0 : BOOL;  (* 분기 위치 제품 감지 *)
    LS_PUSH_EXT  AT %IX1.1 : BOOL;  (* 푸셔 전진 리밋 *)
    LS_PUSH_RET  AT %IX1.2 : BOOL;  (* 푸셔 후진 리밋 *)
    SS_AUTO      AT %IX1.3 : BOOL;  (* 자동/수동 선택 (TRUE = 자동, 단선 시 수동) *)
    PB_JOG_FWD   AT %IX1.4 : BOOL;  (* 수동 정회전 조그 (a) *)
    PB_JOG_REV   AT %IX1.5 : BOOL;  (* 수동 역회전 조그 (a) *)
    PB_PUSH_MAN  AT %IX1.6 : BOOL;  (* 수동 푸셔 전진 (a) *)
    (* ----- 출력 ----- *)
    MC_FWD       AT %QX0.0 : BOOL;  (* 정회전 전자접촉기 *)
    MC_REV       AT %QX0.1 : BOOL;  (* 역회전 전자접촉기 *)
    SOL_PUSH     AT %QX0.2 : BOOL;  (* 푸셔 솔레노이드 *)
    LAMP_RUN     AT %QX0.3 : BOOL;  (* 운전 램프 *)
    LAMP_ALARM   AT %QX0.4 : BOOL;  (* 알람 램프 *)
    BUZZER       AT %QX0.5 : BOOL;  (* 부저 *)
    LAMP_AUTO    AT %QX0.6 : BOOL;  (* 자동 모드 램프 *)
    ALARM_CODE   AT %QW1   : WORD;  (* 알람 코드 *)
END_VAR
VAR
    (* ----- 모니터링용 (주소 미할당). located 변수와 같은 VAR 블록에 섞지 않음 ----- *)
    CNT_A        : UINT;            (* 양품 수량 *)
    CNT_B        : UINT;            (* B품 수량 *)
    STATE        : INT;             (* 현재 상태 번호 (3 = 수동) *)
    (* ----- 제어 FB 인스턴스 ----- *)
    Line         : FB_SortConveyor;
END_VAR

Line(PB_START_FWD := PB_START_FWD,
     PB_START_REV := PB_START_REV,
     PB_STOP      := PB_STOP,
     EMG_STOP     := EMG_STOP,
     OL_OK        := OL_OK,
     PB_RESET     := PB_RESET,
     SEN_ENTRY    := SEN_ENTRY,
     SEN_TYPE_B   := SEN_TYPE_B,
     SEN_DIVERT   := SEN_DIVERT,
     LS_PUSH_EXT  := LS_PUSH_EXT,
     LS_PUSH_RET  := LS_PUSH_RET,
     SS_AUTO      := SS_AUTO,
     PB_JOG_FWD   := PB_JOG_FWD,
     PB_JOG_REV   := PB_JOG_REV,
     PB_PUSH_MAN  := PB_PUSH_MAN);

MC_FWD     := Line.MC_FWD;
MC_REV     := Line.MC_REV;
SOL_PUSH   := Line.SOL_PUSH;
LAMP_RUN   := Line.LAMP_RUN;
LAMP_ALARM := Line.LAMP_ALARM;
BUZZER     := Line.BUZZER;
LAMP_AUTO  := Line.LAMP_AUTO;
ALARM_CODE := Line.ALARM_CODE;
CNT_A      := Line.CNT_A;
CNT_B      := Line.CNT_B;
STATE      := Line.STATE;

END_PROGRAM
