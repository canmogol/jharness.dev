// A small reader of server-sent events: `event:` and `data:` lines; an event ends at a blank line.
import { trim } from "../config/units.ts";
import { ModelException } from "./modelprovider.ts";

/** Spec 163: the longest line, and the longest data of one event; a server that sends more is cut off, not buffered. */
export const MAX_LINE = 4 * 1024 * 1024;
const tooLong = (): ModelException => new ModelException(`the server sent an event longer than ${MAX_LINE / (1024 * 1024)} MiB`);

/** The lines of a text that comes in parts, as many at a time as a part ends. They end with LF, CR or CRLF, as the format allows. */
export async function* lines(parts: AsyncIterable<string>): AsyncGenerator<string[], void, undefined> {
  let line = "", open = false, afterCr = false;
  for await (const part of parts) {
    const end = /[\r\n]/g;
    const whole: string[] = [];
    let from = 0;
    if (part === "") continue;
    if (afterCr && part[0] === "\n") from = 1;
    afterCr = false;
    while (from < part.length) {
      end.lastIndex = from;
      const at = end.exec(part)?.index ?? part.length;
      if (line.length + at - from > MAX_LINE) throw tooLong();
      line += part.slice(from, at);
      open = at === part.length;
      if (open) break;
      whole.push(line);
      line = "";
      from = at + 1;
      if (part[at] !== "\r") continue;
      if (from === part.length) afterCr = true;
      else if (part[from] === "\n") from++;
    }
    if (whole.length > 0) yield whole;
  }
  if (open) yield [line];
}
async function* decoded(bytes: AsyncIterable<Uint8Array>): AsyncGenerator<string, void, undefined> {
  const d = new TextDecoder("utf-8", { ignoreBOM: true });
  for await (const b of bytes) yield d.decode(b, { stream: true });
  yield d.decode();
}

/** How long events that are there already may be read before others get a turn. */
const TURN_MS = 10;
/** Gives each event to `on`, until that says false. Says whether it did, not that the stream ended first. */
export async function read(body: AsyncIterable<Uint8Array>, on: (event: string | null, data: string) => boolean | Promise<boolean>): Promise<boolean> {
  let event: string | null = null, data = "";
  let until = performance.now() + TURN_MS;
  for await (const some of lines(decoded(body))) for (const line of some) {
    if (performance.now() > until) {
      await new Promise<void>(r => { setImmediate(r); });
      until = performance.now() + TURN_MS;
    }
    if (line === "") {
      if ((data !== "" || event !== null) && !await on(event, data)) return true;
      event = null;
      data = "";
    } else if (line.startsWith("event:")) event = trim(line.slice(6));
    else if (line.startsWith("data:")) {
      if (data !== "") data += "\n";
      if (data.length + line.length > MAX_LINE) throw tooLong();
      data += line.slice(line[5] === " " ? 6 : 5);
    }
  }
  return (data !== "" || event !== null) && !await on(event, data);
}
