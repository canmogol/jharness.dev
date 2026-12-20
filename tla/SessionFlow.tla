---------------------------- MODULE SessionFlow ----------------------------
(***************************************************************************)
(* Spec 181 (D-217): the session flow of the terminal UI, as a design      *)
(* model. One main agent takes turns; messages typed while a turn runs     *)
(* wait in a queue and go next as one message; a turn may ask a question,  *)
(* run a foreground subagent or start background ones; Esc stops the       *)
(* running turn; finished background subagents start automatic turns, at   *)
(* most MaxAuto in a row since the user's last message; /exit ends it all. *)
(*                                                                         *)
(* The seeded JUnit test SessionFlowModelTest runs the same states and     *)
(* steps against the real code (Tui, Session, AgentLoop, SubagentRunner,   *)
(* TerminalPrompter). Names here match its Step enum.                      *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    Msgs,        \* the messages the user may type, each once
    Subs,        \* the background subagents the main agent may start, each once
    MaxAuto,     \* agent.autoTurns
    MaxRunning,  \* agent.subagentsRunning
    EscStopsAll, \* TRUE: Esc stops the automatic turns after any turn (spec 181); FALSE: only after an automatic one (before)
    EscChecksTurn \* TRUE: Esc's interrupt reaches only the turn it was for (spec 181); FALSE: whatever turn runs then (before)

VARIABLES
    main,      \* the main agent: "idle", "model" (waits for the model), "question", "fgsub" (a foreground subagent runs)
    isAuto,    \* whether the running main turn is an automatic one
    running,   \* how many main turns run now
    queue,     \* the messages typed while a turn runs, in order
    typed,     \* the messages typed so far
    sent,      \* [Msgs -> Nat]: how many main turns carried each message
    turnMsgs,  \* the messages the running main turn carries
    sub,       \* [Subs -> state] of each background subagent
    fg,        \* the foreground subagent of the running turn: "none", "model", "cancelled"
    question,  \* the main agent's question: "none", "open", "claimed"
    outcomes,  \* how many outcomes (an answer or a stop) the current question got
    autoRun,   \* automatic turns in a row since the user's last message
    closed,    \* the session ended (/exit)
    escPending, \* Esc cancelled its turn's model call; its interrupt of the turn's thread is still on its way
    escStale,  \* another turn started since that Esc
    lateStop   \* an Esc's interrupt stopped a turn it wasn't for

vars == <<main, isAuto, running, queue, typed, sent, turnMsgs, sub, fg, question, outcomes, autoRun, closed, escPending, escStale, lateStop>>

SubStates == {"none", "model", "question", "finished", "delivered", "stopped", "cancelled"}
Live == {"model", "question"}

\* The messages of a sequence, as a set.
Range(s) == {s[i] : i \in 1..Len(s)}
RunningSubs == {s \in Subs : sub[s] \in Live}
DeliveryPending == \E s \in Subs : sub[s] = "finished"

TypeOK ==
    /\ main \in {"idle", "model", "question", "fgsub"}
    /\ isAuto \in BOOLEAN
    /\ running \in 0..2
    /\ queue \in Seq(Msgs)
    /\ typed \subseteq Msgs
    /\ sent \in [Msgs -> 0..2]
    /\ turnMsgs \subseteq Msgs
    /\ sub \in [Subs -> SubStates]
    /\ fg \in {"none", "model", "cancelled"}
    /\ question \in {"none", "open", "claimed"}
    /\ outcomes \in 0..2
    /\ autoRun \in 0..MaxAuto
    /\ closed \in BOOLEAN
    /\ escPending \in BOOLEAN
    /\ escStale \in BOOLEAN
    /\ lateStop \in BOOLEAN

Init ==
    /\ main = "idle"
    /\ isAuto = FALSE
    /\ running = 0
    /\ queue = <<>>
    /\ typed = {}
    /\ sent = [m \in Msgs |-> 0]
    /\ turnMsgs = {}
    /\ sub = [s \in Subs |-> "none"]
    /\ fg = "none"
    /\ question = "none"
    /\ outcomes = 0
    /\ autoRun = 0
    /\ closed = FALSE
    /\ escPending = FALSE
    /\ escStale = FALSE
    /\ lateStop = FALSE

(* A main turn starts with the messages ms (none for an automatic turn). The replies of finished background   *)
(* subagents go with it, so they are delivered. The caller sets running.                                      *)
Start(ms, auto) ==
    /\ main' = "model"
    /\ isAuto' = auto
    /\ turnMsgs' = ms
    /\ sent' = [m \in Msgs |-> IF m \in ms THEN sent[m] + 1 ELSE sent[m]]
    /\ sub' = [s \in Subs |-> IF sub[s] = "finished" THEN "delivered" ELSE sub[s]]
    /\ fg' = "none"
    /\ question' = "none"

\* Whether After(ar) starts another turn.
StartsNext(ar) == queue # <<>> \/ (DeliveryPending /\ ar < MaxAuto)

\* An action other than Esc's own: a turn it starts (nt) while an Esc's interrupt is on its way makes that Esc stale.
EscTrack(nt) ==
    /\ escStale' = (escStale \/ (escPending /\ nt))
    /\ UNCHANGED <<escPending, lateStop>>

(* The running turn ended (done or stopped) with the automatic-turn count `ar`: the queue goes next as one     *)
(* message; else an automatic turn if a reply waits and the count allows it; else the agent is idle.          *)
After(ar) ==
    IF queue # <<>>
    THEN /\ Start(Range(queue), FALSE)
         /\ running' = running        \* one turn ended, one started
         /\ queue' = <<>>
         /\ autoRun' = 0
    ELSE IF DeliveryPending /\ ar < MaxAuto
    THEN /\ Start({}, TRUE)
         /\ running' = running
         /\ queue' = queue
         /\ autoRun' = ar + 1
    ELSE /\ main' = "idle"
         /\ isAuto' = FALSE
         /\ running' = running - 1
         /\ turnMsgs' = {}
         /\ fg' = "none"
         /\ question' = "none"
         /\ UNCHANGED <<queue, sent, sub>>
         /\ autoRun' = ar

\* The user types message m: a turn starts with it, or it waits in the queue. A question takes the prompt, so
\* nothing is typed then but its answer.
Type(m) ==
    /\ ~closed
    /\ m \notin typed
    /\ main # "question"
    /\ typed' = typed \cup {m}
    /\ IF main = "idle"
       THEN /\ Start({m}, FALSE)
            /\ running' = 1
            /\ autoRun' = 0
            /\ UNCHANGED queue
       ELSE /\ queue' = Append(queue, m)
            /\ UNCHANGED <<main, isAuto, running, turnMsgs, sent, sub, fg, question, autoRun>>
    /\ EscTrack(main = "idle")
    /\ UNCHANGED <<outcomes, closed>>

\* The model's reply has no code: the turn is done.
MainDone ==
    /\ ~closed /\ main = "model"
    /\ After(autoRun)
    /\ EscTrack(StartsNext(autoRun))
    /\ UNCHANGED <<typed, outcomes, closed>>

\* The model's code asks a question (a write in ask mode).
MainAsk ==
    /\ ~closed /\ main = "model"
    /\ main' = "question" /\ question' = "open" /\ outcomes' = 0
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<isAuto, running, queue, typed, sent, turnMsgs, sub, fg, autoRun, closed>>

\* The terminal or the browser claims the open question: only the first claim counts.
Claim ==
    /\ ~closed /\ main = "question" /\ question = "open"
    /\ question' = "claimed" /\ outcomes' = outcomes + 1
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, sub, fg, autoRun, closed>>

\* The claimed answer reaches the code, which goes on to the model.
Answered ==
    /\ ~closed /\ main = "question" /\ question = "claimed"
    /\ main' = "model" /\ question' = "none"
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<isAuto, running, queue, typed, sent, turnMsgs, sub, fg, outcomes, autoRun, closed>>

\* The model's code starts background subagent s; the code goes on to the model at once.
SpawnBg(s) ==
    /\ ~closed /\ main = "model" /\ sub[s] = "none" /\ Cardinality(RunningSubs) < MaxRunning
    /\ sub' = [sub EXCEPT ![s] = "model"]
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, fg, question, outcomes, autoRun, closed>>

\* The model's code runs a foreground subagent, which waits for its own model.
SpawnFg ==
    /\ ~closed /\ main = "model"
    /\ main' = "fgsub" /\ fg' = "model"
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<isAuto, running, queue, typed, sent, turnMsgs, sub, question, outcomes, autoRun, closed>>

\* The foreground subagent finished; its reply is the code's result.
FgDone ==
    /\ ~closed /\ main = "fgsub" /\ fg = "model"
    /\ main' = "model" /\ fg' = "none"
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<isAuto, running, queue, typed, sent, turnMsgs, sub, question, outcomes, autoRun, closed>>

\* Esc: the running turn stops; its foreground subagent with it, an open question is stopped (its one outcome).
\* The chain of automatic turns stops until the user writes again. Before spec 181 only an automatic turn's Esc did
\* that, so a stopped turn of the user's started an automatic turn at once (SessionFlowBefore.cfg shows it).
\* Esc cancels the model call first, which ends the turn; the rest of its stop (the interrupted mark, a later model
\* cancel, the interrupt of the turn's thread) comes after (EscLands), and the next turn may have started by then. One Esc is on its way at a time here.
EscAr == IF EscStopsAll \/ isAuto THEN MaxAuto ELSE autoRun

Esc ==
    /\ ~closed /\ ~escPending /\ main \in {"model", "question", "fgsub"}
    /\ After(EscAr)
    /\ outcomes' = IF question = "open" THEN outcomes + 1 ELSE outcomes
    /\ escPending' = TRUE
    /\ escStale' = StartsNext(EscAr)
    /\ UNCHANGED <<typed, closed, lateStop>>

\* The rest of Esc's stop arrives. Since spec 181 each part is dropped when its turn ended; before, it stopped whatever turn ran
\* then, which failed with an error (SessionFlowLateEsc.cfg shows it).
EscLands ==
    /\ escPending
    /\ escPending' = FALSE /\ escStale' = FALSE
    /\ IF ~EscChecksTurn /\ escStale /\ main \in {"model", "question", "fgsub"}
       THEN /\ lateStop' = TRUE
            /\ After(autoRun)
            /\ outcomes' = IF question = "open" THEN outcomes + 1 ELSE outcomes
            /\ UNCHANGED <<typed, closed>>
       ELSE UNCHANGED <<lateStop, main, isAuto, running, queue, typed, sent, turnMsgs, sub, fg, question, outcomes, autoRun, closed>>

\* A background subagent's model replies without code: it finished, and its reply waits for a main turn.
SubDone(s) ==
    /\ ~closed /\ sub[s] = "model"
    /\ sub' = [sub EXCEPT ![s] = "finished"]
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, fg, question, outcomes, autoRun, closed>>

\* A background subagent's code asks a question; it is held until the user answers it.
SubAsk(s) ==
    /\ ~closed /\ sub[s] = "model"
    /\ sub' = [sub EXCEPT ![s] = "question"]
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, fg, question, outcomes, autoRun, closed>>

SubAnswer(s) ==
    /\ ~closed /\ sub[s] = "question"
    /\ sub' = [sub EXCEPT ![s] = "model"]
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, fg, question, outcomes, autoRun, closed>>

\* /stop: a stopped subagent's reply starts no turn.
Stop(s) ==
    /\ ~closed /\ sub[s] \in Live
    /\ sub' = [sub EXCEPT ![s] = "stopped"]
    /\ EscTrack(FALSE)
    /\ UNCHANGED <<main, isAuto, running, queue, typed, sent, turnMsgs, fg, question, outcomes, autoRun, closed>>

\* A finished subagent's reply starts an automatic turn when the main agent is idle.
AutoStart ==
    /\ ~closed /\ main = "idle" /\ DeliveryPending /\ autoRun < MaxAuto
    /\ Start({}, TRUE)
    /\ running' = 1
    /\ autoRun' = autoRun + 1
    /\ EscTrack(TRUE)
    /\ UNCHANGED <<queue, typed, outcomes, closed>>

\* /exit: the running turn stops, the queue is dropped, every subagent still running is cancelled.
Close ==
    /\ ~closed
    /\ closed' = TRUE
    /\ main' = "idle" /\ isAuto' = FALSE /\ running' = 0 /\ queue' = <<>> /\ turnMsgs' = {}
    /\ fg' = IF fg = "model" THEN "cancelled" ELSE fg
    /\ question' = "none"
    /\ outcomes' = IF question = "open" THEN outcomes + 1 ELSE outcomes
    /\ sub' = [s \in Subs |-> IF sub[s] \in Live THEN "cancelled" ELSE sub[s]]
    /\ escPending' = FALSE /\ escStale' = FALSE
    /\ UNCHANGED <<typed, sent, autoRun, lateStop>>

Next ==
    \/ \E m \in Msgs : Type(m)
    \/ MainDone \/ MainAsk \/ Claim \/ Answered \/ SpawnFg \/ FgDone \/ Esc \/ EscLands \/ AutoStart \/ Close
    \/ \E s \in Subs : SpawnBg(s) \/ SubDone(s) \/ SubAsk(s) \/ SubAnswer(s) \/ Stop(s)

(* The model eventually stops asking and answers without code; the user eventually answers; the host's own    *)
(* steps happen. Typing, Esc, /stop and /exit are the user's and need no fairness.                            *)
Fairness ==
    /\ SF_vars(MainDone)
    /\ WF_vars(Claim) /\ WF_vars(Answered) /\ WF_vars(FgDone) /\ WF_vars(AutoStart) /\ WF_vars(EscLands)
    /\ \A s \in Subs : SF_vars(SubDone(s)) /\ WF_vars(SubAnswer(s))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Safety *)

\* At most one main turn runs.
OneTurn == running <= 1 /\ (running = 1 <=> main # "idle")

\* No message goes to the model twice.
NeverTwice == \A m \in Msgs : sent[m] <= 1

\* A typed message is sent, waits in the queue, or was dropped by /exit: never lost while the session runs.
NeverLost == \A m \in typed : sent[m] = 1 \/ m \in Range(queue) \/ closed

\* A message waits only while a turn runs.
QueueOnlyWhileBusy == queue # <<>> => main # "idle"

\* A question gets one outcome at most: one answer, or one stop.
AnsweredOnce == outcomes <= 1

\* A foreground subagent runs only inside its parent's turn.
FgInsideTurn == fg = "model" => main = "fgsub"

\* After /exit nothing runs.
NothingAfterClose == closed => main = "idle" /\ RunningSubs = {} /\ queue = <<>>

\* Automatic turns stay under the cap.
AutoCapped == autoRun <= MaxAuto

\* Esc stops only the turn it was for.
EscOwnTurn == ~lateStop

Safety == TypeOK /\ OneTurn /\ NeverTwice /\ NeverLost /\ QueueOnlyWhileBusy /\ AnsweredOnce /\ FgInsideTurn
          /\ NothingAfterClose /\ AutoCapped /\ EscOwnTurn

\* Esc returns to idle, unless messages the user typed meanwhile go next (then a user turn runs, never an automatic one).
EscStops == [][Esc => (main' = "idle" \/ (queue # <<>> /\ main' = "model" /\ ~isAuto'))]_vars

\* A foreground subagent is cancelled with its parent's turn: Esc never leaves it waiting.
FgEndsWithTurn == [][Esc => fg' = "none"]_vars

(* Liveness *)

\* Every typed message reaches the model, unless the session ended first.
EverySent == \A m \in Msgs : (m \in typed) ~> (sent[m] = 1 \/ closed)

\* Every turn ends.
TurnsEnd == (main # "idle") ~> (main = "idle" \/ closed)

\* Every background subagent finishes, is stopped, or is cancelled with the session.
SubsEnd == \A s \in Subs : (sub[s] \in Live) ~> (sub[s] \in {"finished", "delivered", "stopped", "cancelled"})

=============================================================================
