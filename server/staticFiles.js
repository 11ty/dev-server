import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

import mime from "mime";
import { parse as parseRange, combineRanges } from "range-parser";
import { TemplatePath } from "@11ty/eleventy-utils";
import { escapeText } from "entities/escape";
import { createDebug } from "obug";

import Redirects from "./redirects.js";

const require = createRequire(import.meta.url);
// CommonJS, typed as a default export
/** @type {typeof import("@11ty/recursive-copy").default.shouldCopy} */
const shouldCopy = require("@11ty/recursive-copy").shouldCopy;
const debug = createDebug("Eleventy:DevServer");

// `server/` -> package root, where `client/` lives
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.join(__dirname, "..");

const BYTES_RANGE_REGEXP = /^ *bytes=/;

// Status codes that can be served from a custom `<status>.html` page in the output directory
export const CUSTOM_ERROR_PAGE_STATUSES = new Set([404, 500]);

// Common web file extensions and their content types
export const CONTENT_TYPES = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.br': 'application/x-brotli',
  '.cjs': 'application/javascript',
  '.css': 'text/css',
  '.csv': 'text/csv',
  '.eot': 'application/vnd.ms-fontobject',
  '.eps': 'application/postscript',
  '.gif': 'image/gif',
  '.gz': 'application/gzip',
  '.htm': 'text/html',
  '.html': 'text/html',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'application/javascript',
  '.json': 'application/json',
  '.m4v': 'video/mp4',
  '.map': 'application/json',
  '.md': 'text/markdown',
  '.mjs': 'application/javascript',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.rss': 'application/rss+xml',
  '.svg': 'image/svg+xml',
  '.tar': 'application/x-tar',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml',
  '.zip': 'application/zip',
};

/**
 * Static file resolution and serving.
 *
 * Deliberately synchronous: these run on whichever thread owns the HTTP server.
 * `fs.readFileSync`/`existsSync` are main-thread syscalls that bypass the libuv
 * threadpool, so they stay fast even while a build has the threadpool saturated.
 * Swapping these for `fs.promises` measures ~25x slower under that load.
 */
export default class StaticFiles {
  #redirects;

  constructor(dir, options) {
    this.dir = dir;
    this.fileCache = {};
    this.passthroughCopies = [];
    this.setOptions(options);
  }

  get logger() {
    return this.options.logger;
  }

  #liveReloadInclude;
  #liveReloadExclude;

  setOptions(options) {
    this.options = options;
    let { liveReload } = options;
    let { include = ["*"], exclude = [] } = liveReload && typeof liveReload === "object" ? liveReload : { include: liveReload ? ["*"] : [] };
    let toPatterns = (list) => list.map(pathname => new URLPattern({ pathname: this.getServerPath(pathname) }));
    this.#liveReloadInclude = toPatterns(include);
    this.#liveReloadExclude = toPatterns(exclude);
    this.#redirects = options.redirects ? new Redirects(this.dir, options.redirects, options.logger) : undefined;
  }

  // Allowed list of files that can be served from outside `dir`
  // `dot` and `junk` default to Eleventy’s passthrough copy defaults
  setPassthroughCopies(entries) {
    if(entries) {
      this.passthroughCopies = entries.map(({ url, inputPath, dot = true, junk = false }) => ({ url, inputPath, dot, junk }));
      debug( "Setting passthrough copies (emulated passthrough copy) %O", this.passthroughCopies );
    }
  }

  // Passthrough copies override `aliases` option entries with the same URL
  #getAliases() {
    let aliases = new Map();
    for(let url in this.options.aliases || {}) {
      aliases.set(url, { inputPath: this.options.aliases[url] });
    }
    for(let { url, inputPath, dot, junk } of this.passthroughCopies) {
      aliases.set(url, { inputPath, copyOptions: { dot, junk } });
    }
    return aliases;
  }

  matchPassthroughAlias(url) {
    for(let [targetUrl, { inputPath: file, copyOptions }] of this.#getAliases()) {
      if(!targetUrl) {
        continue;
      }

      if(url.startsWith(targetUrl)) {
        let inputDirectoryPath = file + url.slice(targetUrl.length);

        // Skip files passthrough copy wouldn’t copy (e.g. `.DS_Store`)
        if(copyOptions && !shouldCopy(inputDirectoryPath, copyOptions)) {
          continue;
        }

        // e.g. addPassthroughCopy("img/") but <img src="/img/built/IdthKOzqFA-350.png">
        // generated by the image plugin (written to the output folder)
        // If they do not exist in the input directory, this will fallback to the output directory.
        if(this.#isServable(inputDirectoryPath, file)) {
          return inputDirectoryPath;
        }
      }
    }
    return false;
  }

  isFileInDirectory(dir, file) {
    let relative = path.relative(path.resolve(dir), path.resolve(file));
    return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
  }

  // Decodes each segment on its own, so an encoded separator (`%2f`, `%5c`) can't become a real one.
  #decodeUrlPath(urlPath) {
    return urlPath.split("/").map(segment => {
      let decoded;
      try {
        decoded = decodeURIComponent(segment);
      } catch(e) {
        throw new Error("Invalid path");
      }
      if(decoded === ".." || decoded.includes("/") || decoded.includes("\\")) {
        throw new Error("Invalid path");
      }
      return decoded;
    }).join("/");
  }

  // Like most production servers, dotfiles (e.g. `.htaccess`) are copied but not served, except `/.well-known/` (opt out with `dotfiles: true`)
  #isHiddenPath(urlPath) {
    if(this.options.dotfiles) {
      return false;
    }
    return this.#decodeUrlPath(urlPath).split("/").some((segment, index) => {
      return segment.startsWith(".") && !(index === 1 && segment === ".well-known");
    });
  }

  getOutputDirFilePath(filepath, filename = "") {
    let decodedPath = this.#decodeUrlPath(filepath);

    let computedPath;
    if(filename === ".html") {
      // The root has no `resource.html` (it would sit beside the output directory)
      if(!decodedPath.split("/").some(Boolean)) {
        return;
      }

      // avoid trailing slash for filepath/.html requests
      let prefix = path.join(this.dir, decodedPath);
      if(prefix.endsWith(path.sep)) {
        prefix = prefix.substring(0, prefix.length - path.sep.length);
      }
      computedPath = prefix + filename;
    } else {
      computedPath = path.join(this.dir, decodedPath, filename);
    }

    if(!filename) { // is a direct URL request (not an implicit .html or index.html add)
      let alias = this.matchPassthroughAlias(decodedPath);

      if(alias) {
        if(!this.isFileInDirectory(".", alias)) {
          throw new Error("Invalid path");
        }

        return alias;
      }
    }

    // Check that the file is in the output path
    if(!this.isFileInDirectory(this.dir, computedPath)) {
      throw new Error("Invalid path");
    }

    return computedPath;
  }

  // Whether the path differs from the file on disk only by case (possible on macOS and Windows).
  #differsOnlyByCase(filepath, root) {
    let real = fs.realpathSync.native(filepath);
    let expected = path.join(fs.realpathSync.native(root), path.relative(root, filepath));
    return real !== expected && real.toLowerCase() === expected.toLowerCase();
  }

  // Whether the file is still inside `root` after following symlinks (and Windows junctions), where `root` may be a symlink itself.
  #isRealFileInDirectory(root, filepath) {
    return this.isFileInDirectory(root, filepath) && this.isFileInDirectory(fs.realpathSync.native(root), fs.realpathSync.native(filepath));
  }

  #isServable(filepath, root = this.dir) {
    if(!fs.existsSync(filepath)) {
      return false;
    }
    if(!this.options.externalSymlinks && !this.#isRealFileInDirectory(root, filepath)) {
      debug( "Skipping %o, it resolves outside of %o (opt out with `externalSymlinks: true`)", filepath, root );
      return false;
    }
    // Like most production servers, only an exact-case match counts unless `caseSensitive: false`.
    return this.options.caseSensitive === false || !this.#differsOnlyByCase(filepath, root);
  }

  isOutputFilePathExists(rawPath) {
    // Aliased paths were already checked against their own directory
    let root = this.isFileInDirectory(this.dir, rawPath) ? this.dir : rawPath;
    return this.#isServable(rawPath, root) && !TemplatePath.isDirectorySync(rawPath);
  }

  /* Use conventions documented here https://www.zachleat.com/web/trailing-slash/
   * resource.html exists:
   *    /resource matches
   *    /resource/ redirects to /resource
   * resource/index.html exists:
   *    /resource redirects to /resource/
   *    /resource/ matches
   * both resource.html and resource/index.html exists:
   *    /resource matches /resource.html
   *    /resource/ matches /resource/index.html
   */
  mapUrlToFilePath(url) {
    try {
      return this.#mapUrlToFilePath(url);
    } catch(e) {
      // Traversal attempts and malformed encodings
      if(e.message === "Invalid path") {
        return {
          statusCode: 404,
        };
      }
      throw e;
    }
  }

  #mapUrlToFilePath(url) {
    // Note: `localhost` is not important here, any host would work
    let u = new URL(url, "http://localhost/");
    url = u.pathname;

    // Remove PathPrefix from start of URL
    if (this.options.pathPrefix !== "/") {
      // Requests to root should redirect to new pathPrefix
      if(url === "/") {
        return {
          statusCode: 302,
          url: this.options.pathPrefix,
        }
      }

      // Requests to anything outside of root should fail with 404
      if (!url.startsWith(this.options.pathPrefix)) {
        return {
          statusCode: 404,
        };
      }

      url = url.slice(this.options.pathPrefix.length - 1);
    }

    if(this.#isHiddenPath(url)) {
      return {
        statusCode: 404,
      };
    }

    let rawPath = this.getOutputDirFilePath(url);
    if (this.isOutputFilePathExists(rawPath)) {
      return {
        statusCode: 200,
        filepath: rawPath,
      };
    }

    let indexHtmlPath = this.getOutputDirFilePath(url, this.options.indexFileName);
    let indexHtmlExists = this.#isServable(indexHtmlPath);

    let htmlPath = this.getOutputDirFilePath(url, ".html");
    // No `resource.html` for the root
    let htmlExists = htmlPath !== undefined && this.#isServable(htmlPath);

    // /resource/ => /resource/index.html
    if (indexHtmlExists && url.endsWith("/")) {
      return {
        statusCode: 200,
        filepath: indexHtmlPath,
      };
    }
    // /resource => resource.html
    if (htmlExists && !url.endsWith("/")) {
      return {
        statusCode: 200,
        filepath: htmlPath,
      };
    }

    // /resource => redirect to /resource/
    if (indexHtmlExists && !url.endsWith("/")) {
      return {
        statusCode: 301,
        url: u.pathname + "/",
      };
    }

    // /resource/ => redirect to /resource
    if (htmlExists && url.endsWith("/")) {
      return {
        statusCode: 301,
        url: u.pathname.substring(0, u.pathname.length - 1),
      };
    }

    return {
      statusCode: 404,
    };
  }

  #readFile(filepath) {
    if(this.options.useCache && this.fileCache[filepath]) {
      return this.fileCache[filepath];
    }

    let contents = fs.readFileSync(filepath, {
      encoding: this.options.encoding,
    });

    if(this.options.useCache) {
      this.fileCache[filepath] = contents;
    }

    return contents;
  }

  readFile(filepath) {
    return this.#readFile(filepath);
  }

  /**
   * Used for the reload client only
   * @returns {String}
   */
  getFileContents(localpath, rootDir) {
    let filepath;
    let searchLocations = [];

    if(rootDir) {
      searchLocations.push(TemplatePath.absolutePath(rootDir, localpath));
    }

    // fallbacks for file:../ installations
    searchLocations.push(TemplatePath.absolutePath(PACKAGE_ROOT, localpath));

    for(let loc of searchLocations) {
      if(fs.existsSync(loc)) {
        filepath = loc;
        break;
      }
    }

    return this.#readFile(filepath);
  }

  getReloadClientContents() {
    return this.getFileContents("./client/reload-client.js");
  }

  getIdiomorphPath() {
    return require.resolve("idiomorph/dist/idiomorph.esm.js");
  }

  getDomDiffPath() {
    return require.resolve("@11ty/dom-diff");
  }

  /**
   * @param {String} data
   */
  sri(data) {
    return `sha512-${crypto.createHash("sha512").update(data).digest("base64")}`
  }

  getServerPath(pathname) {
    // duplicate slashes
    if(this.options.pathPrefix.endsWith("/") && pathname.startsWith("/")) {
      pathname = pathname.slice(1);
    }
    return `${this.options.pathPrefix}${pathname}`;
  }

  isLiveReloadEnabled(url) {
    let { pathname } = new URL(url, "http://localhost/");
    let matches = pattern => pattern.test({ pathname });
    return this.#liveReloadInclude.some(matches) && !this.#liveReloadExclude.some(matches);
  }

  // URL for a script injected by the dev server, under `pathPrefix`.
  getInjectedScriptPath(filename) {
    return this.getServerPath(`${this.options.injectedScriptsFolder}/${filename}`);
  }

  // Returns `reload-client.js`, `idiomorph.js`, `dom-diff.js`, or `events` (the live reload stream) for their URLs (with or without `pathPrefix`), otherwise `undefined`.
  matchInjectedScript(url) {
    let { pathname } = new URL(url, "http://localhost/");
    for(let filename of ["reload-client.js", "idiomorph.js", "dom-diff.js", "events"]) {
      // Unprefixed paths still work for pages cached with the old script URL
      if(pathname === this.getInjectedScriptPath(filename) || pathname === `/${this.options.injectedScriptsFolder}/${filename}`) {
        return filename;
      }
    }
  }

  augmentContentWithNotifier(content, options = {}) {
    let { integrityHash, scriptContents } = options;
    if(!scriptContents) {
      scriptContents = this.getReloadClientContents();
    }
    if(!integrityHash) {
      integrityHash = this.sri(scriptContents);
    }

    // This isn't super necessary because it's a local file, but it's included anyway
    let script = `<script type="module" integrity="${integrityHash}" src="${this.getInjectedScriptPath("reload-client.js")}"></script>`;

    if (content.includes("</head>")) {
      return content.replace("</head>", `${script}</head>`);
    }

    // If the HTML document contains an importmap, insert the module script after the importmap element
    let importMapRegEx = /<script type=\\?importmap\\?[^>]*>(\n|.)*?<\/script>/gmi;
    let importMapMatch = content.match(importMapRegEx)?.[0];

    if (importMapMatch) {
      return content.replace(importMapMatch, `${importMapMatch}${script}`);
    }

    // <title> is the only *required* element in an HTML document
    if (content.includes("</title>")) {
      return content.replace("</title>", `</title>${script}`);
    }

    // If you've reached this section, your HTML is invalid!
    // We want to be super forgiving here, because folks might be in-progress editing the document!
    if (content.includes("</body>")) {
      return content.replace("</body>", `${script}</body>`);
    }
    if (content.includes("</html>")) {
      return content.replace("</html>", `${script}</html>`);
    }
    if (content.includes("<!doctype html>")) {
      return content.replace("<!doctype html>", `<!doctype html>${script}`);
    }

    // Notably, works without content at all!!
    return (content || "") + script;
  }

  /**
   * Infer a content-type from a filepath.
   * @returns {string|undefined}
   */
  getFileContentType(filepath, res) {
    let contentType = res.getHeader("Content-Type");

    // Content-Type might be already set via middleware
    if (contentType) {
      return contentType;
    }

    const ext = path.extname(filepath).toLowerCase();

    // First check our common types
    if (CONTENT_TYPES[ext]) {
      contentType = CONTENT_TYPES[ext];
    } else {
      // Fallback to mime package for other types
      contentType = mime.getType(filepath);
    }

    if (!contentType) {
      return;
    }

    // Add charset for text-based content types
    const textTypes = [
      'text/',
      'text/html',
      'application/javascript',
      'application/json',
      'application/xml',
      'application/yaml',
      'application/x-www-form-urlencoded'
    ];

    // Check if the content type matches any text-based MIME types to determine if charset should be added
    if (textTypes.some(type => contentType.startsWith(type))) {
      contentType = `${contentType}; charset=${this.options.encoding}`;
    }

    return contentType;
  }

  // Resolves the static output the server would serve for `url` as a web Response.
  // Lets `onRequest` read build-time content for request-time transforms (#30).
  getContentResponse(url) {
    let match = this.mapUrlToFilePath(url);

    if(match.statusCode === 200 && match.filepath) {
      let contentType = this.getFileContentType(match.filepath, { getHeader() {} });
      let headers = contentType ? { "Content-Type": contentType } : undefined;
      return new Response(fs.readFileSync(match.filepath), { status: 200, headers });
    }

    // Redirects (e.g. trailing-slash normalization) carry a Location
    if(match.url) {
      return new Response(null, { status: match.statusCode, headers: { Location: match.url } });
    }

    return new Response(null, { status: match.statusCode || 404 });
  }

  renderFile(filepath, res) {
    let contents = fs.readFileSync(filepath);
    let contentType = this.getFileContentType(filepath, res);

    for(const [key, value] of Object.entries(this.options.headers)){
      res.setHeader(key, value);
    }

    if (!contentType) {
      return res.end(contents);
    }

    res.setHeader("Content-Type", contentType);

    if (contentType.startsWith("text/html")) {
      // the string is important here, wrapResponse expects strings internally for HTML content (for now)
      return res.end(contents.toString());
    }

    return res.end(contents);
  }

  /**
   * @param {String} type
   * @param {number} size
   * @param {{start: number, end: number}} [range]
   */
  #contentRange(type, size, range) {
    return type + ' ' + (range ? range.start + '-' + range.end : '*') + '/' + size
  }

  /**
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * This runs at the end of the middleware chain
   */
  // Serves an allowed `<status>.html` from the output directory if it exists, otherwise a minimal error page.
  sendError(req, res, statusCode, message) {
    if(res.headersSent) {
      return res.end();
    }

    if(CUSTOM_ERROR_PAGE_STATUSES.has(statusCode)) {
      let customPath = this.getOutputDirFilePath(`${statusCode}.html`);
      if(this.isOutputFilePathExists(customPath)) {
        res.statusCode = statusCode;
        return this.renderFile(customPath, res);
      }
    }

    let body = `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${escapeText(message)}</pre>\n</body>\n</html>\n`;

    // Headers from upstream middleware don't describe this body
    for(let name of ["Content-Encoding", "Content-Language", "Content-Range"]) {
      res.removeHeader(name);
    }

    res.statusCode = statusCode;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if(req.method === "HEAD") {
      return res.end();
    }

    // A string, so the live reload client is injected
    res.end(body);
  }

  // Returns true when a `redirects` rule answered the request.
  #serveRedirect(req, res, match) {
    let redirect = this.#redirects?.match(req.url);
    // Like Netlify, an existing file wins unless the rule is forced (`!`)
    if(!redirect || (!redirect.force && match.statusCode !== 404)) {
      return false;
    }
    debug( "Redirect rule for %o: %O", req.url, redirect );

    if(redirect.status >= 300 && redirect.status < 400) {
      res.statusCode = redirect.status;
      res.setHeader("Location", redirect.to);
      res.end();
      return true;
    }

    // Proxying to another origin is unsupported
    if(redirect.external) {
      return false;
    }

    let target = this.mapUrlToFilePath(redirect.to);
    if(target.statusCode !== 200 || !target.filepath) {
      return false;
    }

    res.statusCode = redirect.status;
    this.renderFile(target.filepath, res);
    return true;
  }

  serve(req, res) {
    // middleware (maybe a serverless request) already set a body upstream, skip this part
    if(!res._shouldForceEnd) {
      let match = this.mapUrlToFilePath(req.url);
      debug( req.url, match );

      if(this.#serveRedirect(req, res, match)) {
        return;
      }

      if (match) {
        if (match.statusCode === 200 && match.filepath) {
          // Content-Range request, probably Safari trying to stream video
          // If the client includes an If-Range header,
          // serve them the whole thing. We don't include
          // last-modified or etags headers, so these
          // requests are invalid.
          if (BYTES_RANGE_REGEXP.test(req.headers.range) && !req.headers['if-range'])  {
            return fs.stat(match.filepath, (err, stat) => {
              if (err) {
                res.statusCode = 404;
                res.end('File not found');
                return;
              }

              let contentType = this.getFileContentType(match.filepath, res);
              let len = stat.size;

              const { code, ranges: parsedRanges } = parseRange(len, req.headers.range);
              const ranges = combineRanges(parsedRanges);

              // Tell clients that they can send ranges.
              res.setHeader('Accept-Ranges', 'bytes');
              res.setHeader('Cache-Control', 'public, max-age=0');
              if (contentType) {
                res.setHeader("Content-Type", contentType);
              }

              // unsatisfiable
              if (parsedRanges.length === 0 && (code & 2)) {
                // 416 Requested Range Not Satisfiable
                res.statusCode = 416;
                res.setHeader('Content-Range', this.#contentRange('bytes', len))
                return res.end();
              } else if (!(code & 1) && ranges.length === 1) {
              // valid (syntactically invalid/multiple ranges are treated as a regular response)
                // Content-Range
                res.statusCode = 206;
                res.setHeader('Content-Range', this.#contentRange('bytes', len, ranges[0]))

                // adjust for requested range
                let start = ranges[0].start
                len = ranges[0].end - ranges[0].start + 1
                let end = ranges[0].end
                res.setHeader('Content-Length', len)
                if (req.method === 'HEAD') {
                  res.end()
                  return
                }
                const stream = fs.createReadStream(match.filepath, {
                  start, end
                });
                stream.pipe(res);
                const cleanup = () => {
                  stream.destroy();
                  res.destroy();
                }
                res.on('close', cleanup);
                stream.on('error', cleanup);
                stream.on('end', cleanup);
              } else {
                // Just send multi-range requests as full files.
                return this.renderFile(match.filepath, res);
              }
            });
          }
          return this.renderFile(match.filepath, res);
        }

        // Redirects, usually for trailing slash to .html stuff
        if (match.url) {
          res.statusCode = match.statusCode;
          res.setHeader("Location", match.url);
          return res.end();
        }

        let raw404Path = this.getOutputDirFilePath("404.html");
        if(match.statusCode === 404 && this.isOutputFilePathExists(raw404Path)) {
          res.statusCode = match.statusCode;
          return this.renderFile(raw404Path, res);
        }
      }
    }

    if(res.body && !res.bodyUsed) {
      if(res._shouldForceEnd) {
        res.end();
      } else {
        let message = "A response was never written to the stream. Are you missing a server middleware with `res.end()`?";
        this.logger.error(`HTTP 500: ${message}`);
        return this.sendError(req, res, 500, message);
      }
    }

    let pathname;
    try {
      pathname = new URL(req.url, "http://localhost/").pathname;
    } catch(e) {
      pathname = "resource";
    }
    return this.sendError(req, res, 404, `Cannot ${req.method} ${pathname}`);
  }
}
