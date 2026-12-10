import path from "node:path";
import fs from "node:fs";

import netlify from "./redirects/netlify.js";

/**
 * @typedef {{ from: string, query: URLSearchParams, to: string, status: number, force: boolean }} RedirectRule
 * @typedef {{ filename: string, parse(contents: string): RedirectRule[] }} RedirectsAdapter
 * @typedef {{ to: string, status: number, force: boolean, external: boolean }} RedirectMatch
 */

/** @type {Record<string, RedirectsAdapter>} */
export const ADAPTERS = {
  netlify,
};

// Trailing slashes don't matter to matching, like on Netlify
function getSegments(pathname) {
  return pathname.split("/").filter(Boolean);
}

/**
 * @param {RedirectRule} rule
 * @param {URL} url
 * @returns {Record<string, string> | undefined}
 */
function matchRule(rule, url) {
  let params = {};
  let fromSegments = getSegments(rule.from);
  let urlSegments = getSegments(url.pathname);

  let splat = fromSegments.at(-1) === "*";
  if(splat) {
    fromSegments.pop();
    if(urlSegments.length < fromSegments.length) {
      return;
    }
    params.splat = urlSegments.slice(fromSegments.length).join("/");
  } else if(urlSegments.length !== fromSegments.length) {
    return;
  }

  for(let [index, segment] of fromSegments.entries()) {
    if(segment.startsWith(":")) {
      params[segment.slice(1)] = urlSegments[index];
    } else if(segment !== urlSegments[index]) {
      return;
    }
  }

  for(let [key, value] of rule.query) {
    if(!url.searchParams.has(key)) {
      return;
    }
    if(value.startsWith(":")) {
      params[value.slice(1)] = url.searchParams.get(key);
    } else if(url.searchParams.get(key) !== value) {
      return;
    }
  }

  return params;
}

export default class Redirects {
  #adapter;
  #filepath;
  #mtimeMs;
  /** @type {RedirectRule[]} */
  #rules = [];

  /**
   * @param {string} dir
   * @param {string} adapterName
   */
  constructor(dir, adapterName) {
    this.#adapter = ADAPTERS[adapterName];
    if(!this.#adapter) {
      throw new Error(`Unknown \`redirects\` adapter: ${adapterName}. Expected one of: ${Object.keys(ADAPTERS).join(", ")}.`);
    }
    this.#filepath = path.join(dir, this.#adapter.filename);
  }

  // Re-parsed only when the file changes, since builds rewrite it
  #getRules() {
    let stat = fs.statSync(this.#filepath, { throwIfNoEntry: false });
    if(!stat?.isFile()) {
      this.#mtimeMs = undefined;
      this.#rules = [];
    } else if(stat.mtimeMs !== this.#mtimeMs) {
      this.#mtimeMs = stat.mtimeMs;
      this.#rules = this.#adapter.parse(fs.readFileSync(this.#filepath, "utf8"));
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
      let params = matchRule(rule, url);
      if(!params) {
        continue;
      }

      let to = rule.to.replace(/:([A-Za-z_]\w*)/g, (placeholder, name) => params[name] ?? placeholder);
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
