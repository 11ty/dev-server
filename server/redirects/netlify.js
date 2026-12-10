// Netlify `_redirects` file: https://docs.netlify.com/manage/routing/redirects/overview/
export default {
  filename: "_redirects",

  /**
   * @param {string} contents
   * @returns {import("../redirects.js").RedirectRule[]}
   */
  parse(contents) {
    let rules = [];
    for(let line of contents.split(/\r?\n/)) {
      let tokens = line.trim().split(/\s+/).filter(Boolean);
      if(tokens.length < 2 || tokens[0].startsWith("#")) {
        continue;
      }

      let [from, ...rest] = tokens;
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

      rules.push({ from, query, to, status, force });
    }
    return rules;
  },
};
