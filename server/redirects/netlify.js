import path from "node:path";

import { tokenizeRedirectsFile, createSegmentMatcher, substitutePlaceholders } from "./redirectsFile.js";

// Netlify `_redirects` file: https://docs.netlify.com/manage/routing/redirects/overview/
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
    for(let [from, ...rest] of tokenizeRedirectsFile(contents)) {
      // Domain-level rules can't match on a local server
      if(!from.startsWith("/")) {
        continue;
      }

      let query = new URLSearchParams();
      while(rest.length > 0 && !rest[0].startsWith("/") && !URL.canParse(rest[0])) {
        let [key, value = ""] = String(rest.shift()).split("=");
        query.append(key, value);
      }

      let to = rest.shift();
      if(!to) {
        continue;
      }

      let status = 301;
      let force = false;
      let statusToken = rest[0]?.match(/^(\d{3})(!?)$/);
      if(statusToken) {
        rest.shift();
        status = parseInt(statusToken[1], 10);
        force = statusToken[2] === "!";
      }

      // Conditions (`Country=`, `Language=`, `Role=`, `Cookie=`) can't be evaluated locally
      if(rest.some(token => token.includes("="))) {
        continue;
      }

      let matchPath = createSegmentMatcher(from);
      rules.push({
        status,
        force,
        match(url) {
          let params = matchPath(url);
          if(!params) {
            return;
          }
          for(let [key, value] of query) {
            let actual = url.searchParams.get(key);
            if(actual === null) {
              return;
            }
            if(value.startsWith(":")) {
              params[value.slice(1)] = actual;
            } else if(actual !== value) {
              return;
            }
          }
          return substitutePlaceholders(to, params);
        },
      });
    }
    return rules;
  },
};
