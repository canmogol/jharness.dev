// The text of /help, and the commands in it.

/** The commands by the alphabet, each with its forms; then the keys (spec 046). */
export const HELP = `\
Commands:
  /agents         list this session's subagents
  /agents active|done|failed  list only those that work, are done, or ended otherwise
  /agents NAME    show a subagent's last 20 events
  /answer [NAME]  answer a held question (main, or a background subagent's) and stay in the main chat
  /checks [on|off]  show the checks the settings run after edits and before done, with their last results; or turn them off or on for this session
  /clear          empty the conversation so the model starts fresh (files stay as they are)
  /close NAME|idle  close an idle subagent, or all idle ones, to free its memory (the one you talk to stays)
  /compact        summarize the conversation now to free context
  /context        show how full the model's context is
  /copy [N|code]  copy the last reply, code block N or the last code block to the clipboard
  /diff           show the last turn's file changes
  /diffs [show|short|hide]  when a file changes, show its diff, one line or nothing (questions and /diff always show diffs)
  /events         show the event level and the session log file
  /events LEVEL   none (replies and questions), steps, details (also api calls, permissions, processes) or all
  /exit           quit (also /quit, /q, or Ctrl-D)
  /extensions [KIND [NAME]]  list custom agents, commands (/c-NAME), functions (fn.NAME), skills (/s-NAME), hooks, plugins, MCP servers and git tokens, one \
kind, or one whole
  /extensions reload  pick up extensions changed since start: plugins now; protected files, models and their keys, MCP servers, tools and instruction files when the turn ends
  /follow [NAME]  watch a subagent's steps and diffs live; the main view shows only main's (Esc stops watching)
  /follow all     watch main and every subagent in one stream, each subagent's lines tagged; the prompt stays (Esc or /follow main ends it)
  /help           show this help (or type / and press Tab)
  /hook-from-rule [N|TEXT] [--project]  turn a rule into a hook: without one, list your instruction files' rules; the model drafts it, JHarness tests it \
and asks before saving it
  /lsp [on|off]   show the language servers, their state and last diagnostics; or turn them off or on for this session
  /mode [NAME]    show or switch the permission mode: ask, accept-edits, plan or auto (Shift+Tab cycles)
  /model          list model profiles
  /model NAME     switch to another profile
  /mount [PATH]   list the read-only mounts, or mount a folder now (saved in the project; --user for every project, --session for now)
  /network        list the network rules, built-in denies and this session's allows
  /network allow|deny X [--project]   add a rule (host, *.suffix, IP or CIDR, optional :port)
  /network remove X [--project]       remove the rules naming X
  /network reload re-read both rules files
  /plugins [NAME] list the plugins, or one plugin's rows, actions, calls and question
  /plugins NAME ACTION   pick a plugin's action ("send" ones fill your input; nothing is sent)
  /plugins off|on NAME   turn a plugin off or on for this session
  /plugins reload  read both plugin folders again: start new plugins, restart changed ones, stop removed ones
  /processes      list the background processes the agent started (dev servers, watch modes)
  /processes stop ID|all   stop one of them, or all
  /reviewer [on|off]  show the action reviewer, its state and how this session's reviews went; or turn its scores off or on for this session (rule checks \
stay on)
  /rewind N       undo every turn after turn N (add --force to overwrite your own edits)
  /stop NAME|all  stop a running background subagent, or all of them
  /switch NAME    talk to a subagent: your messages and its questions go to it (/switch main goes back)
  /theme [NAME]   list the color themes, or switch to one and save it as ui.theme
  /thinking       show or hide the model's thinking
  /todos [AGENT]  show an agent's todo list (default: the one you talk to)
  /todos [AGENT] add TEXT|done N|remove N   change it; the agent is told
  /undo           undo the last turn's file changes and remove it from the conversation
  /unmount PATH   remove a read-only mount now and from the settings that hold it
  /usage          show this session's tokens and cost, for each agent
  /view           show this session in the browser: a watch link, and a control link with panels
Keys:
  @PATH           attach a file or folder to the prompt (Tab completes the path)
  Shift+Enter, Alt+Enter, Ctrl-J  new line; Enter sends
  Esc             stop the running turn (messages sent while it runs wait for it to end); while following all, back to the main view
  Shift+Tab       cycle the permission mode: ask, accept-edits, plan
  Ctrl+G          dictate: start and stop recording; the text goes in at the cursor, Esc cancels (ui.dictationKey)
`;
/** Each command and the first line of its description, for Tab. */
export const COMMANDS: ReadonlyMap<string, string> = (() => {
  const all = new Map<string, string>();
  for (const l of HELP.split("\n")) {
    const [, name, about] = /^ {2}(\/[a-z][a-z-]*)\S*(?: \S+)*?\s{2,}(\S.*)$/.exec(l) ?? [];
    if (name !== undefined && !all.has(name)) all.set(name, about!);
  }
  return all;
})();
/** Other names of built-in commands (spec 041); they aren't in the help, nor offered. */
export const ALIASES: ReadonlyMap<string, string> = new Map([["/quit", "/exit"], ["/q", "/exit"]]);
