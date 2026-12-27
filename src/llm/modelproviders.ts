import { ANTHROPIC, type ModelProfile } from "../config/modelprofiles.ts";
import type { Lookup } from "../config/secrets.ts";
import type { EventBus, Origin } from "../events/bus.ts";
import * as Environment from "../events/environment.ts";
import { AnthropicProvider } from "./anthropicprovider.ts";
import type { HttpProvider, Options } from "./httpprovider.ts";
import { OpenAiCompatibleProvider } from "./openaicompatibleprovider.ts";

/** The provider for a model profile (D-032). It uses the egress proxy that runs when it is made. */
export const create = (p: ModelProfile, bus: EventBus, origin: () => Origin, env: Lookup = Environment.get, o: Options = {}): HttpProvider =>
  new (p.provider === ANTHROPIC ? AnthropicProvider : OpenAiCompatibleProvider)(p, bus, origin, env, o);
