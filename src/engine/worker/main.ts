import { worker } from "./worker.ts";
worker(process.argv[2] ?? "").catch(() => { process.exit(4); });
