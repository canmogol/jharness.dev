// Made-up replies that go on after their first js block, in the shapes that real models give (spec 264), and the streams that carry them.
import { write, type Fields } from "../../src/events/json.ts";
import { chunk } from "./streams.ts";

export const FIRST = "I'll read both.\n\n```js\napi.readFile(\"src/a.ts\") + \"\\n----\\n\" + api.readFile(\"src/b.ts\")\n```";
export interface Shape {
  readonly name: string;
  readonly reply: string;
  /** What stays of it, without the line ends before what is left out. */
  readonly kept: string;
  readonly ended: "block" | "result";
  /** Whether one of the request's stop sequences is met where the reply ends. */
  readonly sequence: boolean;
}
export const SHAPES: readonly Shape[] = [
  { name: "a second block", reply: `${FIRST}\n\n\`\`\`js\napi.readFile("src/c.ts")\n\`\`\`\n\nBoth are fine.`, kept: FIRST, ended: "block", sequence: true },
  { name: "eight blocks in a row", reply: Array(8).fill('```js\napi.readFile("a")\n```').join("\n"), kept: '```js\napi.readFile("a")\n```', ended: "block", sequence: true },
  { name: "hundreds of empty blocks", reply: FIRST + "\n\n```js\n```".repeat(400), kept: FIRST, ended: "block", sequence: true },
  { name: "empty blocks without a label", reply: FIRST + "\n\n```\n```".repeat(50), kept: FIRST, ended: "block", sequence: false },
  { name: "words between two blocks", reply: `${FIRST}\n\nThen the third:\n\n\`\`\`js\napi.readFile("src/c.ts")\n\`\`\``, kept: FIRST + "\n\nThen the third:", ended: "block", sequence: false },
  { name: "a made-up result", reply: `${FIRST}\n\n\nResult of your code:\nexport const a = 1;\n----\nexport const b = 2;\n\nBoth export a number.`, kept: FIRST, ended: "result", sequence: true },
  { name: "a made-up result on the line itself", reply: `${FIRST}\nResult of your code: 42\n\nSo it is 42.`, kept: FIRST, ended: "result", sequence: false },
];
/** Replies that nothing is taken from. */
export const WHOLE: readonly string[] = [
  FIRST, FIRST + "\n", FIRST + "\n\nI'll compare them next.", `${FIRST}\n\nThe file will be:\n\n\`\`\`json\n{"a": 1}\n\`\`\`\n`, "No code here, and no ```js in a line.",
  "````js\napi.writeFile(\"README.md\", `# Use\n\n```js\nrun()\n```\n\n```js\nstop()\n```\n`)\n````", "```json\n{\"a\": 1}\n```\n\n```js\n1\n```",
  "Result of your code: is what I wait for.\n\n```js\n1\n```", `${FIRST}\n\nThe Result of your code: soon.`, FIRST + "\n\n``", FIRST + "\n\nResult of your",
];

const event = (e: Fields): string => `event: ${e["type"]}\ndata: ${write(e)}\n\n`;
/** Cut into parts of `size` characters, as tokens would be. */
export const parts = (s: string, size: number): string[] => Array.from({ length: Math.ceil(s.length / size) }, (_, i) => s.slice(i * size, (i + 1) * size));
export interface Ending { readonly reason?: string; readonly sequence?: string | null; readonly output?: number; readonly thinking?: number }
/** An Anthropic stream of a text; without an ending it is one that goes on. */
export function anthropic(text: string, end: Ending | null = {}, size = 7): string {
  const start = [
    event({ type: "message_start", message: { id: "msg_9", type: "message", role: "assistant", content: [], model: "claude-test", stop_reason: null, stop_sequence: null,
      usage: { input_tokens: 10, cache_read_input_tokens: 900, cache_creation_input_tokens: 90, output_tokens: 1 } } }),
    ...text === "" ? [] : [event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      ...parts(text, size).map(t => event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } }))],
  ];
  if (end === null) return start.join("");
  const { reason = "end_turn", sequence = null, output = 321, thinking } = end;
  return [...start, ...text === "" ? [] : [event({ type: "content_block_stop", index: 0 })],
    event({ type: "message_delta", delta: { stop_reason: reason, stop_sequence: sequence },
      usage: { output_tokens: output, ...thinking !== undefined && { output_tokens_details: { thinking_tokens: thinking } } } }),
    event({ type: "message_stop" })].join("");
}
/** A Chat Completions stream of a text that goes on. */
export const openAi = (text: string, size = 7): string => parts(text, size).map(t => chunk(t)).join("");
