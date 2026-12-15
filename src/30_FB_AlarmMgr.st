(* =====================================================================
   FB_AlarmMgr : 알람 래치 / 부저 / 리셋 부품 FB
   ---------------------------------------------------------------------
   - 설비와 무관한 재사용 부품. 알람 원인은 비트(WORD)로 받는다.
   - TRIG에 들어온 비트는 CODE에 래치된다(원인이 사라져도 유지).
   - 아직 래치되지 않은 새 비트가 생기면 부저 ON.
   - 리셋 버튼 상승 에지:
       CLEAR_OK = TRUE이고 지금 발생 중인 비트가 없으면
         CODE = 0, 부저 OFF, RESET_DONE 1스캔 펄스
       그렇지 않으면 부저만 OFF (알람 확인)
   - 리셋 버튼을 누르고 있는 것(레벨)만으로는 아무 일도 없다.
   - 램프는 상위 FB가 ACTIVE로 만든다.
   ===================================================================== *)
FUNCTION_BLOCK FB_AlarmMgr
VAR_INPUT
    TRIG       : WORD;          (* 이번 스캔에 발생 중인 알람 비트 *)
    CLEAR_OK   : BOOL;          (* 모든 알람 원인 해소 (리셋 허용) *)
    RESET      : BOOL;          (* 리셋 버튼 (레벨) *)
END_VAR
VAR_OUTPUT
    CODE       : WORD;          (* 래치된 알람 비트 *)
    ACTIVE     : BOOL;          (* 알람 있음 (CODE <> 0) *)
    BUZZER     : BOOL;          (* 부저 *)
    RESET_DONE : BOOL;          (* 리셋 성공한 스캔에만 TRUE *)
END_VAR
VAR
    ResetEdge  : R_TRIG;        (* 리셋 버튼 상승 에지 *)
END_VAR

ResetEdge(CLK := RESET);
RESET_DONE := FALSE;

(* 래치 + 새 비트면 부저 *)
IF (TRIG AND NOT CODE) <> 16#0000 THEN
    BUZZER := TRUE;
END_IF;
CODE := CODE OR TRIG;

(* 리셋 *)
IF ResetEdge.Q THEN
    BUZZER := FALSE;
    IF CLEAR_OK AND (TRIG = 16#0000) THEN
        CODE := 16#0000;
        RESET_DONE := TRUE;
    END_IF;
END_IF;

IF CODE = 16#0000 THEN
    BUZZER := FALSE;
END_IF;
ACTIVE := CODE <> 16#0000;

END_FUNCTION_BLOCK
