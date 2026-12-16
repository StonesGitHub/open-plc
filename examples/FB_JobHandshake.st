FUNCTION_BLOCK FB_JobHandshake
// Offline example. Call once per 20 ms task.
VAR_INPUT
    Request : BOOL;
    Ack : BOOL;
    ClearFault : BOOL;
END_VAR
VAR_OUTPUT
    Busy : BOOL;
    Done : BOOL;
    Timeout : BOOL;
END_VAR
VAR
    LimitMs : DINT := 3000;
    ElapsedMs : DINT;
    Armed : BOOL;
    Prev : BOOL;
END_VAR
Done := FALSE;
IF NOT Request THEN
    Busy := FALSE;
    IF ClearFault THEN
        Timeout := FALSE;
    END_IF;
ELSIF NOT Prev AND NOT Timeout THEN
    Busy := TRUE;
    ElapsedMs := 0;
    Armed := NOT Ack;
ELSIF Busy THEN
    ElapsedMs := ElapsedMs + 20;
    IF NOT Ack THEN
        Armed := TRUE;
    END_IF;
    IF Ack AND Armed THEN
        Busy := FALSE;
        Done := TRUE;
    ELSIF ElapsedMs >= LimitMs THEN
        Busy := FALSE;
        Timeout := TRUE;
    END_IF;
END_IF;
Prev := Request;
END_FUNCTION_BLOCK
