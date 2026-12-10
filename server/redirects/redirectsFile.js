// Shared by adapters for `_redirects` style files.

/**
 * Splits a `_redirects` style file into the tokens of each rule.
 * @param {string} contents
 * @returns {string[][]}
 */
export function tokenizeRedirectsFile(contents) {
  return contents.split(/\r?\n/)
    .map(line => line.trim().split(/\s+/).filter(Boolean))
    .filter(tokens => tokens.length >= 2 && !tokens[0].startsWith("#"));
}

/**
 * Matches `_redirects` style paths with `:placeholder` segments and a trailing `*` splat; trailing slashes don't matter.
 * @param {string} from
 * @returns {(url: URL) => Record<string, string> | undefined}
 */
export function createSegmentMatcher(from) {
  let fromSegments = from.split("/").filter(Boolean);
  let splat = fromSegments.at(-1) === "*";
  if(splat) {
    fromSegments.pop();
  }

  return (url) => {
    let urlSegments = url.pathname.split("/").filter(Boolean);
    if(splat ? urlSegments.length < fromSegments.length : urlSegments.length !== fromSegments.length) {
      return;
    }

    let params = {};
    for(let [index, segment] of fromSegments.entries()) {
      if(segment.startsWith(":")) {
        params[segment.slice(1)] = urlSegments[index];
      } else if(segment !== urlSegments[index]) {
        return;
      }
    }
    if(splat) {
      params.splat = urlSegments.slice(fromSegments.length).join("/");
    }
    return params;
  };
}

/**
 * Replaces `:name` placeholders in a target with matched values.
 * @param {string} to
 * @param {Record<string, string>} params
 */
export function substitutePlaceholders(to, params) {
  return to.replace(/:([A-Za-z_]\w*)/g, (placeholder, name) => params[name] ?? placeholder);
}
