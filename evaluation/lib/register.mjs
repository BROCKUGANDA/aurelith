/** Registers the extensionless-TS resolver for the current process. */
import { register } from "node:module";
register("./loader.mjs", import.meta.url);
