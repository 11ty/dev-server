import path from "node:path";

/**
 * @typedef {{ source: string, destination: string, permanent?: boolean, statusCode?: number, has?: unknown[], missing?: unknown[] }} VercelRule
 */

/**
 * @param {VercelRule} rule
 * @param {number} status
 * @param {boolean} force
 * @returns {import("../redirects.js").RedirectRule | undefined}
 */
function createRule({ source, destination, has, missing }, status, force) {
  // Conditions can't be evaluated locally
  if(has || missing) {
    return;
  }

  // Vercel uses path-to-regexp syntax, which URLPattern is based on
  let pattern = new URLPattern({ pathname: source });
  return {
    status,
    force,
    match(url) {
      let result = pattern.exec({ pathname: url.pathname });
      if(!result) {
        return;
      }
      let groups = result.pathname.groups;
      return destination.replace(/:([A-Za-z_]\w*)[*+?]?|\$(\d+)/g, (placeholder, name, index) => {
        let key = name ?? String(index - 1);
        return key in groups ? groups[key] ?? "" : placeholder;
      });
    },
  };
}

// `redirects` and `rewrites` in `vercel.json`: https://vercel.com/docs/project-configuration/vercel-json
export default {
  // Lives in the project root, not the output directory
  getFilePath() {
    return path.resolve("vercel.json");
  },

  /**
   * @param {string} contents
   * @returns {import("../redirects.js").RedirectRule[]}
   */
  parse(contents) {
    let { redirects = [], rewrites = [] } = JSON.parse(contents);
    return [
      // Redirects run before the filesystem, rewrites after it
      ...redirects.map(rule => createRule(rule, rule.statusCode ?? (rule.permanent === false ? 307 : 308), true)),
      ...rewrites.map(rule => createRule(rule, 200, false)),
    ].filter(rule => rule !== undefined);
  },
};
