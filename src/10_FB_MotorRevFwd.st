(* =====================================================================
   FB_MotorRevFwd : 정/역 운전 모터 (전자접촉기 2개) 부품 FB
   ---------------------------------------------------------------------
   - 설비와 무관한 재사용 부품. 운전 요청(레벨)을 받아 접촉기 출력을 만든다.
   - PERMIT = FALSE              : 두 출력 즉시 OFF
   - 정/역 요청이 동시에 TRUE     : 두 출력 OFF (어느 쪽도 운전 안 함)
   - 정/역 출력은 어떤 스캔에도 동시에 TRUE가 되지 않는다
   - 한 방향 운전 중 반대 방향만 요청 : 현재 출력 즉시 OFF,
     반대 방향은 READY(두 출력 OFF가 T_RESTART 이상 지속) 뒤에 ON
   - 마지막으로 운전한 방향과 같은 방향의 재요청은 지연 없이 ON
     (기동 지연이 필요한 곳은 상위 FB가 READY로 기동을 막는다)
   - READY는 이번 호출의 출력 기준으로 갱신된다. 상위 FB는 다음 스캔에서
     이 값을 읽어 기동 조건으로 쓴다.
   ===================================================================== *)
FUNCTION_BLOCK FB_MotorRevFwd
VAR_INPUT
    CMD_FWD   : BOOL;               (* 정회전 운전 요청 (레벨) *)
    CMD_REV   : BOOL;               (* 역회전 운전 요청 (레벨) *)
    PERMIT    : BOOL;               (* 운전 허가. FALSE면 즉시 정지 *)
    T_RESTART : TIME := T#500ms;    (* 역전 방지·재기동 지연 시간 *)
END_VAR
VAR_OUTPUT
    MC_FWD    : BOOL;               (* 정회전 전자접촉기 *)
    MC_REV    : BOOL;               (* 역회전 전자접촉기 *)
    READY     : BOOL;               (* 두 출력 OFF가 T_RESTART 이상 지속 *)
END_VAR
VAR
    LastDir   : INT := 0;           (* 마지막 운전 방향: 0 없음, 1 정, 2 역 *)
    tmrOff    : TON;                (* 두 출력 OFF 지속 시간 *)
END_VAR

IF NOT PERMIT OR (CMD_FWD = CMD_REV) THEN
    (* 허가 없음, 요청 없음, 또는 정/역 동시 요청 *)
    MC_FWD := FALSE;
    MC_REV := FALSE;
ELSIF CMD_FWD THEN
    MC_REV := FALSE;
    (* 역전이면 READY가 될 때까지 기다리고, 같은 방향이면 바로 운전 *)
    MC_FWD := READY OR (LastDir = 1);
ELSE
    MC_FWD := FALSE;
    MC_REV := READY OR (LastDir = 2);
END_IF;

IF MC_FWD THEN
    LastDir := 1;
ELSIF MC_REV THEN
    LastDir := 2;
END_IF;

(* 이번 스캔 출력 기준으로 OFF 지속 시간 측정 *)
tmrOff(IN := NOT MC_FWD AND NOT MC_REV, PT := T_RESTART);
READY := tmrOff.Q;

END_FUNCTION_BLOCK
