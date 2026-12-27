import { worker } from "./worker.ts";
worker(process.argv[2] ?? "");
