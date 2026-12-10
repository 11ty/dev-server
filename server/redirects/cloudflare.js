import path from "node:path";

import { tokenizeRedirectsFile, createSegmentMatcher, substitutePlaceholders } from "./redirectsFile.js";

const STATUSES = new Set([200, 301, 302, 303, 307, 308]);

// Cloudflare `_redirects` file: https://developers.cloudflare.com/workers/static-assets/redirects/
export default {
  /** @param {string} dir */
  getFilePath(dir) {
    return path.join(dir, "_redirects");
  },

  /**
   * @param {string} contents
   * @returns {import("../redirects.js").RedirectRule[]}
   */
  parse(contents) {
    let rules = [];
    for(let [from, to, statusToken = "302", ...rest] of tokenizeRedirectsFile(contents)) {
      let status = Number(statusToken);
      if(!from.startsWith("/") || !STATUSES.has(status) || rest.length > 0) {
        continue;
      }

      let matchPath = createSegmentMatcher(from);
      rules.push({
        status,
        // Rules apply even when a file exists at the URL
        force: true,
        match(url) {
          let params = matchPath(url);
          return params && substitutePlaceholders(to, params);
        },
      });
    }
    return rules;
  },
};
