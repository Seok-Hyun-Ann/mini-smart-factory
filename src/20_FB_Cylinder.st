(* =====================================================================
   FB_Cylinder : 단동 실린더 (솔레노이드 1개 + 전진/후진 리밋) 부품 FB
   ---------------------------------------------------------------------
   - 설비와 무관한 재사용 부품. SOL = CMD (단동: SOL OFF = 스프링 후진).
   - 전진 명령이 켜진 뒤 T_MOVE 안에 전진 리밋에 닿지 않으면 FAULT.
   - 전진 명령이 꺼진 뒤 T_MOVE 안에 후진 리밋에 닿지 않으면 FAULT.
     시간은 명령이 바뀐 스캔부터 잰다. 리밋에 닿으면 그 동작의 감시는 끝난다.
   - MON_EN = FALSE : 진행 중인 측정을 취소하고 FAULT = FALSE.
     MON_EN이 다시 TRUE가 되어도 다음 명령 변화 전까지는 감시하지 않는다.
   - FAULT는 래치하지 않는다(래치는 알람 관리 FB가 한다).
   ===================================================================== *)
FUNCTION_BLOCK FB_Cylinder
VAR_INPUT
    CMD     : BOOL;             (* 전진 명령 *)
    LS_EXT  : BOOL;             (* 전진 리밋 *)
    LS_RET  : BOOL;             (* 후진 리밋 *)
    MON_EN  : BOOL;             (* 리밋 타임아웃 감시 허용 *)
    T_MOVE  : TIME := T#2s;     (* 전진/후진 동작 허용 시간 *)
END_VAR
VAR_OUTPUT
    SOL     : BOOL;             (* 솔레노이드 출력 *)
    FAULT   : BOOL;             (* 리밋 타임아웃 (비래치) *)
END_VAR
VAR
    CmdOld  : BOOL;             (* 직전 호출의 명령 (변화 검출용) *)
    ExtWait : BOOL;             (* 전진 리밋 도달 대기 중 *)
    RetWait : BOOL;             (* 후진 리밋 도달 대기 중 *)
    tmrExt  : TON;              (* 전진 동작 시간 *)
    tmrRet  : TON;              (* 후진 동작 시간 *)
END_VAR

SOL := CMD;

(* 명령이 바뀐 스캔에 해당 방향 감시 시작 *)
IF CMD AND NOT CmdOld THEN
    ExtWait := TRUE;
    RetWait := FALSE;
ELSIF NOT CMD AND CmdOld THEN
    RetWait := TRUE;
    ExtWait := FALSE;
END_IF;
CmdOld := CMD;

(* 리밋에 닿으면 감시 종료 *)
IF LS_EXT THEN
    ExtWait := FALSE;
END_IF;
IF LS_RET THEN
    RetWait := FALSE;
END_IF;

(* 감시 비허용: 진행 중 측정 취소 *)
IF NOT MON_EN THEN
    ExtWait := FALSE;
    RetWait := FALSE;
END_IF;

tmrExt(IN := ExtWait, PT := T_MOVE);
tmrRet(IN := RetWait, PT := T_MOVE);
FAULT := tmrExt.Q OR tmrRet.Q;

END_FUNCTION_BLOCK
