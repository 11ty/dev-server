import fs from "node:fs";

import netlify from "./redirects/netlify.js";
import cloudflare from "./redirects/cloudflare.js";
import vercel from "./redirects/vercel.js";

/**
 * @typedef {{ match(url: URL): string | undefined, status: number, force: boolean }} RedirectRule `match` returns the target for a matching URL.
 * @typedef {{ getFilePath(dir: string): string, parse(contents: string): RedirectRule[] }} RedirectsAdapter
 * @typedef {{ to: string, status: number, force: boolean, external: boolean }} RedirectMatch
 */

/** @type {Record<string, RedirectsAdapter>} */
export const ADAPTERS = {
  netlify,
  cloudflare,
  vercel,
};

export default class Redirects {
  #adapter;
  #filepath;
  #logger;
  #mtimeMs;
  /** @type {RedirectRule[]} */
  #rules = [];

  /**
   * @param {string} dir
   * @param {string} adapterName
   * @param {{ error(...args: unknown[]): void }} logger
   */
  constructor(dir, adapterName, logger) {
    this.#adapter = ADAPTERS[adapterName];
    if(!this.#adapter) {
      throw new Error(`Unknown \`redirects\` adapter: ${adapterName}. Expected one of: ${Object.keys(ADAPTERS).join(", ")}.`);
    }
    this.#filepath = this.#adapter.getFilePath(dir);
    this.#logger = logger;
  }

  // Re-parsed only when the file changes, since builds rewrite it
  #getRules() {
    let stat = fs.statSync(this.#filepath, { throwIfNoEntry: false });
    if(!stat?.isFile()) {
      this.#mtimeMs = undefined;
      this.#rules = [];
    } else if(stat.mtimeMs !== this.#mtimeMs) {
      this.#mtimeMs = stat.mtimeMs;
      try {
        this.#rules = this.#adapter.parse(fs.readFileSync(this.#filepath, "utf8"));
      } catch(e) {
        this.#rules = [];
        this.#logger?.error(`Could not parse redirects in ${this.#filepath}: ${e.message}`);
      }
    }
    return this.#rules;
  }

  /**
   * @param {string} requestUrl
   * @returns {RedirectMatch | undefined}
   */
  match(requestUrl) {
    let url = new URL(requestUrl, "http://localhost/");

    for(let rule of this.#getRules()) {
      let to = rule.match(url);
      if(to === undefined) {
        continue;
      }

      let target = new URL(to, url);
      let external = target.origin !== url.origin;

      // The original query string is passed through unless the target sets its own
      if(!target.search && url.search) {
        target.search = url.search;
      }

      return {
        to: external ? target.href : `${target.pathname}${target.search}${target.hash}`,
        status: rule.status,
        force: rule.force,
        external,
      };
    }
  }
}
