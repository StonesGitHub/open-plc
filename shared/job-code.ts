import type { Vendor } from './contract.ts'

/** Single-order demo FB for a 20 ms task. A fresh instance is required for each order. */
export function jobSource(vendor: Vendor): string {
  const tia = vendor === 'tia'
  const logic = `IF NOT (#Passed OR #Alarm) THEN
    IF NOT #Request THEN
        IF #Start THEN
            IF (#OrderId <= 0) OR (#PartId <= 0) OR (#RecipeId <= 0)
                OR (#MinValue > #MaxValue) OR (#TimeoutMs < 20)
                OR (#TimeoutMs > 10000) OR ((#TimeoutMs MOD 20) <> 0) THEN
                #Reason := 10;
            ELSE
                (* Keep one immutable command and its acceptance criteria. *)
                #CmdJob := #OrderId;
                #CmdPart := #PartId;
                #CmdRecipe := #RecipeId;
                #LowLimit := #MinValue;
                #HighLimit := #MaxValue;
                #LimitMs := #TimeoutMs;
                #Request := TRUE;
            END_IF;
        END_IF;
    ELSE
        #ElapsedMs := #ElapsedMs + 20;
        IF #DeviceAck OR #DeviceDone THEN
            IF #ReplyJob <> #CmdJob THEN
                #Reason := 3;
            ELSIF #ReplyPart <> #CmdPart THEN
                #Reason := 4;
            ELSIF #ReplyRecipe <> #CmdRecipe THEN
                #Reason := 5;
            ELSIF #DeviceDone THEN
                (* DONE needs a matching ACK from an earlier scan. *)
                IF NOT #Acknowledged THEN
                    #Reason := 6;
                ELSIF #ResultCode = 1 THEN
                    #Reason := 7;
                ELSIF #ResultCode <> 0 THEN
                    #Reason := 9;
                ELSIF (#Measured < #LowLimit) OR (#Measured > #HighLimit) THEN
                    #Reason := 8;
                ELSE
                    #Passed := TRUE;
                END_IF;
            ELSE
                #Acknowledged := TRUE;
            END_IF;
        END_IF;

        (* Process the deadline scan before diagnosing an absent reply. *)
        IF NOT #Passed AND (#Reason = 0) AND (#ElapsedMs >= #LimitMs) THEN
            IF #Acknowledged THEN
                #Reason := 2;
            ELSE
                #Reason := 1;
            END_IF;
        END_IF;
    END_IF;

    IF #Passed OR (#Reason <> 0) THEN
        #Request := FALSE;
        #Alarm := #Reason <> 0;
    END_IF;
END_IF;`
  return `FUNCTION_BLOCK ${tia ? '"FB_TraceJob"' : 'FB_TraceJob'}
(* Simulation only. Call every 20 ms. Use one instance per job. *)
VAR_INPUT
    Start : BOOL;
    OrderId : DINT;
    PartId : DINT;
    RecipeId : DINT;
    MinValue : DINT;
    MaxValue : DINT;
    TimeoutMs : DINT;
    DeviceAck : BOOL;
    DeviceDone : BOOL;
    ReplyJob : DINT;
    ReplyPart : DINT;
    ReplyRecipe : DINT;
    ResultCode : DINT;
    Measured : DINT;
END_VAR
VAR_OUTPUT
    Request : BOOL;
    Passed : BOOL;
    Alarm : BOOL;
    CmdJob : DINT;
    CmdPart : DINT;
    CmdRecipe : DINT;
    Reason : DINT;
    ElapsedMs : DINT;
END_VAR
VAR
    Acknowledged : BOOL;
    LowLimit : DINT;
    HighLimit : DINT;
    LimitMs : DINT;
END_VAR
${tia ? 'BEGIN\n' + logic : logic.replaceAll('#', '')}
END_FUNCTION_BLOCK`
}
