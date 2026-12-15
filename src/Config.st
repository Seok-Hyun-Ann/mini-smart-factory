(* =====================================================================
   Config : 구성 / 리소스 / 태스크
   - MainTask : 10 ms 주기 태스크에서 PRG_Main을 실행한다.
   ===================================================================== *)
CONFIGURATION Config0
    RESOURCE Res0 ON PLC
        TASK MainTask(INTERVAL := T#10ms, PRIORITY := 0);
        PROGRAM MainInst WITH MainTask : PRG_Main;
    END_RESOURCE
END_CONFIGURATION
