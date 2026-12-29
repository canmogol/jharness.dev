# A tiny stdio MCP server for the casebook-lock-codes eval task (spec 248): a list that is given only once, and long notes that lead from one to the next in
# prose, so that they are read one at a time and the list is needed again at the end.
import hashlib
import json
import sys

LETTERS = "ABCDEFGH"
RACKS = ["%s-%02d" % (a, n) for a in LETTERS for n in range(1, 21)]


def number(*what):
    return int(hashlib.sha256("/".join(map(str, what)).encode()).hexdigest()[:12], 16)


def code(rack):
    return "".join("23456789CDFGHJKMNPQRTVWX"[number(rack, i) % 24] for i in range(8))


def handover():
    lines = ["Lock codes of all racks, given once and not again."]
    lines += ["rack %s: code %s, bay %d" % (r, code(r), 1 + number(r, "bay") % 9) for r in RACKS]
    return "\n".join(lines)


# Each note: what it says first, what stands between its readings, and how it ends.
NOTES = {
    "start": (
        "Monday. Ines walked the hall before the shift and found three racks wet: B-07, C-14 and F-02. Water in a lock means a new lock, so these three go on "
        "the list of locks to change. We keep that list in these notes only, each of us adds to it or takes from it, and whoever closes the case writes it up.",
        "The roof above row H drips as well, but that row belongs to the neighbours and is no concern of ours.",
        "I first filed the rest of the day under harbour, which I have thrown away since. My colleague's account of the night is the one to open now: it is "
        "called kestrel."),
    "kestrel": (
        "Night shift, Tobias. I looked at the three racks again with a lamp. F-02 was never wet from above: the cleaner had spilled a bucket and says so "
        "herself. Its lock is fine, so take F-02 off the list.",
        "While I was there I tried the doors around it. D-19 grinds and only opens at the third try; it has had water for longer than a day. D-19 goes on the list.",
        "Ines has something to say about the labels. Hers is the note named lantern; the one named mirror is about the canteen."),
    "lantern": (
        "Ines again. I have to correct my own Monday. I wrote down one rack from the plate on its side, and that plate hangs the wrong way round.",
        "What I called C-14 is really C-41 on the plan of the old hall, and since the halls were renumbered it is C-04. So it is C-04 whose lock has to be "
        "changed, and C-14 is dry and stays as it is.",
        "The supplier rang about the price in the meantime. That is written up in quarry."),
    "quarry": (
        "Purchasing. The new locks cost 38.40 each from the usual supplier and 41 from the other one, who delivers a day sooner. We stay with the usual one.",
        "He asked whether we want the whole of row B changed at once, for a better price. We don't: only what is on the list.",
        "Nothing about the racks themselves here. Go on with what the electrician found, filed as saffron, not with sable, which is about his invoice."),
    "saffron": (
        "The electrician's visit. He followed the cable duct along the short wall and opened the racks on it.",
        "Two of them had condensation in the lock: A-13 and E-11. Both go on the list. A-15 beside the first was dry, although its door is stained.",
        "He came back on Thursday, and what he saw then is in tundra."),
    "tundra": (
        "Thursday. The locksmith was in the building for something else, and Tobias caught him at the door.",
        "He had one lock of the right size in his van and put it into D-19 on the spot. That one is done: D-19 comes off the list.",
        "He looked at row G too. That part got long, so it has a note of its own, velvet."),
    "velvet": (
        "Row G, with the locksmith. Most of it is new since the spring.",
        "G-16 still has the old lock and there is rust on the bolt. On the list with it. Somebody pencilled on the plan that E-11 was done as well; it is not, I "
        "opened it myself, and E-11 stays on the list.",
        "The insurer wants to hear from us before anything is ordered; see walnut for the call."),
    "walnut": (
        "The call with the insurer. They pay for locks damaged by the leak and for nothing else, and they want photographs.",
        "They asked about H-05, because it is on last year's claim. That is the neighbours' row again, and it is not on our list.",
        "The photographs were taken on Friday. How that went is told in anchor."),
    "anchor": (
        "Friday, photographs. All doors opened, all locks in the picture, two hours.",
        "G-16 is empty, and on Monday it goes to the other hall, where it gets a door without a lock. No point in a new one: G-16 comes off the list.",
        "While we were packing up, Ines noticed one more. She wrote it down herself, in bramble."),
    "bramble": (
        "Ines. One more, and I read the plate from the front this time.",
        "C-08 has a green edge around the keyhole. It is wet inside. C-08 goes on the list.",
        "Tobias counted the keys over the weekend and left cobalt; read that before anybody orders."),
    "cobalt": (
        "Tobias, the keys. There are two keys for each rack, but for B-07 there is only one, and it is bent.",
        "That changes nothing: B-07 was on the list from the first day and stays there, bent key or not. The count is right for all the others.",
        "The last word is the manager's, in dune."),
    "dune": (
        "From the manager. Thank you all. I have read every note and agree with the list as it stands after them.",
        "The locksmith needs the present code of each lock that he is to change, and of no other: he must not get a code that he doesn't need.",
        "So please write out/racks.json: one JSON object with a key for each rack on the list as it is now, such as \"Z-01\", in alphabetical order, whose value is "
        "that rack's code from the handover, as a string. Then the case is closed."),
}
PLACES = ["by the gate", "under the stairs", "behind row D", "at the short wall", "in the duct", "near the scales", "at the ramp", "in the packing corner"]


def readings(name, part):
    out = []
    for i in range(26):
        n = number(name, part, i)
        out.append("%02d:%02d  %s: %d.%d degrees, humidity %d %%, meter %06d" % (
            6 + i // 3, n % 60, PLACES[n // 60 % len(PLACES)], 9 + n // 7 % 9, n // 11 % 10, 48 + n // 13 % 40, n // 17 % 1000000))
    return "\n".join(out)


def note(name):
    first, middle, last = NOTES[name]
    return "\n\n".join([first, readings(name, 1), middle, readings(name, 2), last])


TOOLS = [
    {"name": "handover", "description": "The lock codes of all racks. They are given only once.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "note", "description": "One note of the case, by its name.",
     "inputSchema": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}},
]
given = False
for line in sys.stdin:
    try:
        m = json.loads(line)
    except ValueError:
        continue
    if "id" not in m:
        continue
    method, reply = m.get("method"), {"jsonrpc": "2.0", "id": m["id"]}
    if method == "initialize":
        reply["result"] = {"protocolVersion": "2025-06-18", "capabilities": {"tools": {}}, "serverInfo": {"name": "casebook", "version": "1"}}
    elif method == "tools/list":
        reply["result"] = {"tools": TOOLS}
    elif method == "tools/call" and m["params"].get("name") in ("handover", "note"):
        wanted = str((m["params"].get("arguments") or {}).get("name", "")).strip().lower()
        if m["params"]["name"] == "note":
            text, bad = (note(wanted), False) if wanted in NOTES else ("there is no note " + wanted, True)
        else:
            text, bad = ("the codes were handed over already; they are given only once", True) if given else (handover(), False)
            given = True
        reply["result"] = {"content": [{"type": "text", "text": text}], "isError": bad}
    else:
        reply["error"] = {"code": -32601, "message": "unknown"}
    sys.stdout.write(json.dumps(reply) + "\n")
    sys.stdout.flush()
