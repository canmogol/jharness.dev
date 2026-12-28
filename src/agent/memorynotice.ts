// Spec 247: what the user reads at the start in a container whose memory is short for JHarness.
import { heapWithin } from "../engine/engine.ts";
import { inMb, MB, OWN, type MemoryLimit } from "../events/memorylimit.ts";

/** Below it not even the least that agent code gets fits beside JHarness. */
const LITTLE = OWN + 64 * MB;
/** @param setting the heap limit of the main agent's code in the settings */
export function memoryNotice(l: MemoryLimit | null, setting: number): string | null {
  if (l === null) return null;
  const heap = heapWithin(setting, l), little = l.bytes < LITTLE;
  if (heap === setting && !little) return null;
  return (l.container ? `This container may use ${inMb(l.bytes)} of memory.` : `Programs in this session may use ${inMb(l.bytes)} of memory together.`)
    + (heap === setting ? "" : ` JHarness keeps ${inMb(OWN)} for itself, so agent code gets ${inMb(heap)} for a run instead of ${inMb(setting)}.`)
    + " Give it 512 MB or more, and 2 GB or more for builds."
    + (little ? " That is too little: the system may end JHarness in the middle of its work." : "");
}
