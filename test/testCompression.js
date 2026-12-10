import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import zlib from "node:zlib";
import DevServer from "../server.js";

function getServer(options = {}) {
  let server = new DevServer("test-server", "./test/stubs-compression/", Object.assign({
    logger: { info() {}, log() {}, error() {} },
    portReassignmentRetryCount: 100,
  }, options));
  server.serve(0);
  return server;
}

async function request(server, path, headers = {}) {
  let port = await server.getPort();
  return new Promise((resolve, reject) => {
    http.get({ hostname: "localhost", port, path, headers }, res => {
      let chunks = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("end", () => resolve({ statusCode: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
}

function decode(res) {
  let encoding = res.headers["content-encoding"];
  if(encoding === "br") {
    return zlib.brotliDecompressSync(res.body).toString();
  }
  if(encoding === "gzip") {
    return zlib.gunzipSync(res.body).toString();
  }
  return res.body.toString();
}

const css = fs.readFileSync("./test/stubs-compression/large.css", "utf8");

test("Brotli is preferred when accepted", async () => {
  let server = getServer();
  let res = await request(server, "/large.css", { "Accept-Encoding": "gzip, deflate, br" });
  assert.equal(res.headers["content-encoding"], "br");
  assert.equal(res.headers["vary"], "Accept-Encoding");
  assert.equal(Number(res.headers["content-length"]), res.body.byteLength);
  assert.ok(res.body.byteLength < css.length);
  assert.equal(decode(res), css);
  await server.close();
});

test("gzip when Brotli is not accepted", async () => {
  let server = getServer();
  let res = await request(server, "/large.css", { "Accept-Encoding": "gzip, br;q=0" });
  assert.equal(res.headers["content-encoding"], "gzip");
  assert.equal(decode(res), css);
  await server.close();
});

test("HTML is compressed after the live reload client is injected", async () => {
  let server = getServer();
  let res = await request(server, "/", { "Accept-Encoding": "br" });
  assert.equal(res.headers["content-encoding"], "br");
  assert.equal(Number(res.headers["content-length"]), res.body.byteLength);
  assert.ok(decode(res).includes("<script "));
  await server.close();
});

test("No compression without Accept-Encoding", async () => {
  let server = getServer();
  let res = await request(server, "/large.css");
  assert.equal(res.headers["content-encoding"], undefined);
  assert.equal(res.headers["vary"], "Accept-Encoding");
  assert.equal(res.body.toString(), css);
  await server.close();
});

test("No compression for small or non-text responses", async () => {
  let server = getServer();
  let small = await request(server, "/small.css", { "Accept-Encoding": "br" });
  assert.equal(small.headers["content-encoding"], undefined);
  let font = await request(server, "/font.woff2", { "Accept-Encoding": "br" });
  assert.equal(font.headers["content-encoding"], undefined);
  await server.close();
});

test("No compression for range requests", async () => {
  let server = getServer();
  let res = await request(server, "/large.css", { "Accept-Encoding": "br", "Range": "bytes=0-9" });
  assert.equal(res.statusCode, 206);
  assert.equal(res.headers["content-encoding"], undefined);
  assert.equal(res.body.toString(), css.slice(0, 10));
  await server.close();
});

test("compress: false", async () => {
  let server = getServer({ compress: false });
  let res = await request(server, "/large.css", { "Accept-Encoding": "br" });
  assert.equal(res.headers["content-encoding"], undefined);
  assert.equal(res.headers["vary"], undefined);
  await server.close();
});

test("Middleware responses are compressed", async () => {
  let server = getServer({
    middleware: [
      function(req, res, next) {
        if(req.url === "/middleware") {
          res.setHeader("Content-Type", "text/css");
          return res.end(css);
        }
        next();
      },
    ],
  });
  let res = await request(server, "/middleware", { "Accept-Encoding": "br" });
  assert.equal(res.headers["content-encoding"], "br");
  assert.equal(decode(res), css);
  let fellThrough = await request(server, "/large.css", { "Accept-Encoding": "br" });
  assert.equal(fellThrough.headers["content-encoding"], "br");
  assert.equal(decode(fellThrough), css);
  await server.close();
});

test("Middleware Content-Encoding is kept as is", async () => {
  let gzipped = zlib.gzipSync(css);
  let server = getServer({
    middleware: [
      function(req, res) {
        res.setHeader("Content-Type", "text/css");
        res.setHeader("Content-Encoding", "gzip");
        res.end(gzipped);
      },
    ],
  });
  let res = await request(server, "/large.css", { "Accept-Encoding": "br" });
  assert.equal(res.headers["content-encoding"], "gzip");
  assert.equal(decode(res), css);
  await server.close();
});

test("Compression without the server thread", async () => {
  let server = getServer({ serverThread: false });
  let res = await request(server, "/", { "Accept-Encoding": "gzip" });
  assert.equal(res.headers["content-encoding"], "gzip");
  assert.ok(decode(res).includes("<script "));
  await server.close();
});
