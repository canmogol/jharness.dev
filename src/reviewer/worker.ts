// A thread of the local reviewer's model (crew.ts starts it): a Worker, and an entry of its own in the built program.
import { parentPort, workerData } from "node:worker_threads";
import type { Said, Start } from "./crew.ts";
import { Stopped, Thread, type Job } from "./forward.ts";

const { plan, id, fd, memory, module, threads } = workerData as Start, thread = new Thread(plan, id, fd, memory, module, threads);
parentPort!.on("message", (job: Job) => {
  let said: Said = null;
  try { thread.forward(job); }
  catch (e) {
    thread.stop();
    said = e instanceof Stopped ? "" : (e as Error).message || "a thread of the model failed";
  }
  parentPort!.postMessage(said);
});
