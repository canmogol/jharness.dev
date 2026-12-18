# The terminal take of the demo video (spec 208, D-237). Run by scripts/demo/make.sh, never on its own: make.sh prepares
# the clean setting (scripts/demo/clean-env.sh), the project copy in /tmp/jharness-demo/shop and JHARNESS, then runs VHS
# from its work folder, so the files below land there.
#
# The take: the prompt "fix the failing test", the edit's question answered yes, the test passing in the OS sandbox,
# /diff, then /undo. It waits for text on the screen, each wait with a time limit, instead of fixed sleeps.

Output tui-raw.mp4

Set Shell "bash"
Set Width 960
Set Height 600
Set FontSize 15
Set Padding 18
Set Framerate 24
Set TypingSpeed 60ms
Set WaitTimeout 240s
Set CursorBlink false

# Setup, not recorded: start JHarness in the project. It clears the screen, so the command line doesn't show.
Hide
Type `cd /tmp/jharness-demo/shop && exec "$JHARNESS" --no-plugins`
Enter
Wait+Screen@60s /help for commands/
Sleep 500ms
Show

Sleep 1.5s
Type "fix the failing test"
Sleep 700ms
Enter

# The edit's question: show the diff a moment, then answer yes.
Wait+Screen /Allow (editFile|writeFile)/
Sleep 2.5s
Screenshot tui-poster.png
Type "y"
Sleep 500ms
Enter

# The test passes inside the OS sandbox, then the turn ends: the status line's "turn 1" is no longer followed by
# "working" (the line may end in "…" when the window is narrow).
Wait+Screen /npm exited 0/
Wait+Screen /turn 1 ·(…| [^w])/
Sleep 3.5s

Type "/diff"
Sleep 500ms
Enter
Sleep 4s

Type "/undo"
Sleep 500ms
Enter
Wait+Screen@30s /Undid turn 1/
Sleep 3.5s
