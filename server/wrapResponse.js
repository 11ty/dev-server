import zlib from "node:zlib";

const COMPRESSIBLE_TYPES = [
  "text/",
  "application/javascript",
  "application/json",
  "application/ld+json",
  "application/manifest+json",
  "application/xml",
  "application/rss+xml",
  "application/atom+xml",
  "application/wasm",
  "image/svg+xml",
];

// Matches the default of `compression` and `@polka/compression`
const COMPRESSION_THRESHOLD = 1024;

// Returns the first of `br` or `gzip` that the request accepts.
function getEncoding(acceptEncoding = "") {
  let accepted = new Set();
  for(let entry of String(acceptEncoding).split(",")) {
    let [name, ...params] = entry.split(";").map(s => s.trim().toLowerCase());
    let q = params.find(p => p.startsWith("q="));
    if(name && !(q && parseFloat(q.slice(2)) === 0)) {
      accepted.add(name);
    }
  }
  for(let encoding of ["br", "gzip"]) {
    if(accepted.has(encoding) || accepted.has("*")) {
      return encoding;
    }
  }
}

/**
 * Compresses a complete body when the request, status and content type allow it.
 * @param {WrappedResponse} res
 * @param {string | Uint8Array} body
 * @param {BufferEncoding} [encoding]
 * @returns {string | Uint8Array}
 */
function compressBody(res, body, encoding) {
  if(!res._wrappedCompress || res.headersSent || res.getHeader("Content-Encoding")) {
    return body;
  }
  if(res.statusCode < 200 || res.statusCode === 204 || res.statusCode === 206 || res.statusCode === 304) {
    return body;
  }

  let contentType = String(res._contentType || getContentType(res.getHeaders()) || "").toLowerCase();
  if(!COMPRESSIBLE_TYPES.some(type => contentType.startsWith(type))) {
    return body;
  }

  let vary = res.getHeader("Vary");
  if(!vary) {
    res.setHeader("Vary", "Accept-Encoding");
  } else if(!String(vary).toLowerCase().includes("accept-encoding")) {
    res.setHeader("Vary", `${vary}, Accept-Encoding`);
  }

  let buffer = typeof body === "string" ? Buffer.from(body, encoding || "utf8") : body;
  let contentEncoding = getEncoding(res.req?.headers?.["accept-encoding"]);
  if(!contentEncoding || buffer.byteLength < COMPRESSION_THRESHOLD) {
    return body;
  }

  // Quality 4 is near what CDNs use for on-the-fly compression; the default (11) is slow
  let compressed = contentEncoding === "br"
    ? zlib.brotliCompressSync(buffer, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buffer.byteLength } })
    : zlib.gzipSync(buffer);

  res.setHeader("Content-Encoding", contentEncoding);
  res.setHeader("Content-Length", compressed.byteLength);
  return compressed;
}

function getContentType(headers) {
  if(!headers) {
    return;
  }

  for(let key in headers) {
    if(key.toLowerCase() === "content-type") {
      return headers[key];
    }
  }
}

/**
 * @typedef {import("node:http").ServerResponse & {
 *   body: string | undefined,
 *   bodyUsed: boolean,
 *   isCustomErrorPage?: boolean,
 *   _shouldForceEnd: boolean,
 *   _wrappedOriginalWrite: Function,
 *   _wrappedOriginalWriteHead: Function,
 *   _wrappedOriginalEnd: Function,
 *   _wrappedTransformHtml: ((content: string) => string) | undefined,
 *   _wrappedHeaders: any[][],
 *   _hasEnded: boolean,
 *   _contentType: string | undefined,
 *   _writeCache: string | undefined,
 *   _wrappedCompress: boolean,
 * }} WrappedResponse A response that holds back HTML so the live reload client can be injected.
 */

// Inspired by `resp-modifier` https://github.com/shakyShane/resp-modifier/blob/4a000203c9db630bcfc3b6bb8ea2abc090ae0139/index.js
/**
 * @param {import("node:http").ServerResponse} res
 * @param {(content: string) => string} [transformHtml]
 * @param {{ compress?: boolean }} [options]
 * @returns {WrappedResponse}
 */
export default function wrapResponse(res, transformHtml, { compress = false } = {}) {
  let resp = /** @type {WrappedResponse} */ (res);
  resp._wrappedOriginalWrite = resp.write;
  resp._wrappedOriginalWriteHead = resp.writeHead;
  resp._wrappedOriginalEnd = resp.end;

  resp._wrappedHeaders = [];
  resp._wrappedTransformHtml = transformHtml;
  resp._hasEnded = false;
  resp._shouldForceEnd = false;
  resp._wrappedCompress = compress;

  // Compatibility with web standards Response()
  Object.defineProperty(resp, "body", {
    // Returns write cache
    get: function() {
      if(typeof this._writeCache === "string") {
        return this._writeCache;
      }
    },
    // Usage:
    // res.body = ""; // overwrite existing content
    // res.body += ""; // append to existing content, can also res.write("") to append
    set: function(data) {
      if(typeof data === "string") {
        this._writeCache = data;
      }
    }
  });

  // Compatibility with web standards Response()
  Object.defineProperty(resp, "bodyUsed", {
    get: function() {
      return this._hasEnded;
    }
  })

  // Original signature writeHead(statusCode[, statusMessage][, headers])
  resp.writeHead = function(statusCode, ...args) {
    let headers = args[args.length - 1];
    // statusMessage is a string
    if(typeof headers !== "string") {
      this._contentType = getContentType(headers);
    }

    if((this._contentType || "").startsWith("text/html")) {
      this._wrappedHeaders.push([statusCode, ...args]);
    } else {
      return this._wrappedOriginalWriteHead(statusCode, ...args);
    }
    return this;
  }

  // data can be a String or Buffer
  resp.write = function(data, ...args) {
    // Event streams may never end, so their strings can't wait for `end()`
    let contentType = this._contentType || getContentType(this.getHeaders());
    let isEventStream = contentType?.startsWith("text/event-stream");

    if(typeof data === "string" && !isEventStream) {
      if(!this._writeCache) {
        this._writeCache = "";
      }

      // TODO encoding and callback args
      this._writeCache += data;
    } else {
      // Buffers and event streams
      return this._wrappedOriginalWrite(data, ...args);
    }
    return this;
  }

  // data can be a String or Buffer
  resp.end = /** @type {any} */ (/** @this {WrappedResponse} */ function(data, encoding, callback) {
    resp._hasEnded = true;

    if(typeof this._writeCache === "string" || typeof data === "string") {
      // Strings
      if(!this._writeCache) {
        this._writeCache = "";
      }
      if(typeof data === "string") {
        this._writeCache += data;
      }

      let result = this._writeCache;

      // Only transform HTML
      // Note the “setHeader versus writeHead” note on https://nodejs.org/api/http.html#responsewriteheadstatuscode-statusmessage-headers
      let contentType = this._contentType || getContentType(this.getHeaders());
      if(contentType?.startsWith("text/html")) {
        if(this._wrappedTransformHtml && typeof this._wrappedTransformHtml === "function") {
          result = this._wrappedTransformHtml(result);
          this.setHeader("Content-Length", Buffer.byteLength(result));
        }
      }

      let output = compressBody(this, result, typeof encoding === "string" ? /** @type {BufferEncoding} */ (encoding) : undefined);

      for(let headers of this._wrappedHeaders) {
        this._wrappedOriginalWriteHead(...headers);
      }

      this._writeCache = undefined;
      this._wrappedOriginalWrite(output, typeof output === "string" && typeof encoding === "string" ? encoding : undefined);
      return this._wrappedOriginalEnd(callback);
    } else {
      // Buffer or Uint8Array
      if(data) {
        data = compressBody(this, data);
      }

      for(let headers of this._wrappedHeaders) {
        this._wrappedOriginalWriteHead(...headers);
      }

      if(data) {
        this._wrappedOriginalWrite(data);
      }
      return this._wrappedOriginalEnd(callback);
    }
  });

  return resp;
}
