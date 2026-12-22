import { Idiomorph } from "idiomorph";
import { morphPage as morph } from "./dom-diff.js";

export { dispatchBeforeReload, dispatchReload, dispatchBeforeFullReload } from "./dom-diff.js";

/**
 * `morphPage` for bundlers, with Idiomorph included.
 *
 * @param {Omit<Parameters<typeof morph>[0], "Idiomorph">} options
 * @returns {Promise<boolean>}
 */
export function morphPage(options) {
  return morph({ ...options, Idiomorph });
}
