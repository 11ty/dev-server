import { Idiomorph } from "idiomorph";
import { morphPage as morph } from "./dom-diff.js";

/**
 * `morphPage` for bundlers, with Idiomorph included.
 *
 * @param {Omit<Parameters<typeof morph>[0], "Idiomorph">} options
 * @returns {void}
 */
export function morphPage(options) {
  morph({ ...options, Idiomorph });
}
