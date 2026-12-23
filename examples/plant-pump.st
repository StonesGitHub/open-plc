FUNCTION_BLOCK FB_PumpCheck
// Synthetic offline timing exercise. Do not deploy on a machine.
VAR_INPUT
    Start : BOOL := TRUE;
    ValveOpened : BOOL;
    PumpRunning : BOOL;
    FeedbackLimit : TIME := T#1s;
END_VAR
VAR_OUTPUT
    ValveOpen : BOOL;
    PumpStart : BOOL;
    Running : BOOL;
    Alarm : BOOL;
END_VAR
VAR
    First : BOOL := TRUE;
    ValveWait : TON;
    PumpWait : TON;
END_VAR
IF First AND (ValveOpened OR PumpRunning) THEN
    Alarm := TRUE;
END_IF;
First := FALSE;
ValveWait(IN := Start AND NOT ValveOpened, PT := FeedbackLimit);
PumpWait(IN := Start AND ValveOpened AND NOT PumpRunning, PT := FeedbackLimit);
Alarm := Alarm OR ValveWait.Q OR PumpWait.Q;
ValveOpen := Start AND NOT Alarm;
PumpStart := ValveOpen AND ValveOpened;
Running := PumpStart AND PumpRunning;
END_FUNCTION_BLOCK
