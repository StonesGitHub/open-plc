FUNCTION_BLOCK FB_SignalTiming
(* Tray photoeye. Call once every 20 ms. ET outputs are IEC TIME values. *)
VAR_INPUT
    Raw : BOOL;
END_VAR
VAR_OUTPUT
    Stable : BOOL;
    StableET : TIME;
    Occupied : BOOL;
    ClearET : TIME;
    Arrived : BOOL;
    ClearEdge : BOOL;
    ArrivalPulse : BOOL;
    PulseET : TIME;
END_VAR
VAR
    Qualify : TON;
    HoldClear : TOF;
    OnArrival : R_TRIG;
    OnClear : F_TRIG;
    NotifyArrival : TP;
END_VAR

(* Qualify a tray and bridge a brief loss of the sensor signal. *)
Qualify(IN := Raw, PT := T#60ms);
Stable := Qualify.Q;
StableET := Qualify.ET;

HoldClear(IN := Stable, PT := T#80ms);
Occupied := HoldClear.Q;
ClearET := HoldClear.ET;

(* MatIEC can report ClearEdge on initial low. Do not count it as a departure. *)
OnArrival(CLK := Occupied);
Arrived := OnArrival.Q;
OnClear(CLK := Occupied);
ClearEdge := OnClear.Q;

(* Stretch the arrival indication for slower observers. Use Arrived for counting. *)
NotifyArrival(IN := Occupied, PT := T#200ms);
ArrivalPulse := NotifyArrival.Q;
PulseET := NotifyArrival.ET;
END_FUNCTION_BLOCK
