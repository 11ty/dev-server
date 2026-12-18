import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "http";
import { Worker } from "node:worker_threads";
import DevServer from "../server.js";
import { openEventStream } from "./helpers/eventStream.js";

// The dev server runs its HTTP server on a worker thread by default so that
// requests stay fast while a build occupies the main thread. These tests assert
// that the threaded and single-threaded paths behave identically.

function getOptions(options = {}) {
  options.logger = {
    info: function() {},
    log: function() {},
    error: function() {},
  };
  options.portReassignmentRetryCount = 100;
  return options;
}

async function request(server, path) {
  let port = await server.getPort();

  return new Promise((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path, method: "GET" }, (res) => {
      res.setEncoding("utf8");
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        resolve({ statusCode: res.statusCode, headers: res.headers, body });
      });
    }).on("error", reject);
  });
}

// Runs `fn` against a server in both modes and hands back both results.
async function inBothModes(options, fn) {
  let results = {};
  for(let serverThread of [true, false]) {
    let server = new DevServer("test-server", "./test/stubs/", getOptions(
      Object.assign({}, options, { serverThread })
    ));
    server.serve(0);
    try {
      results[serverThread ? "threaded" : "single"] = await fn(server);
    } finally {
      await server.close();
    }
  }
  return results;
}

test("serverThread is on by default", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  assert.ok(server.isThreaded);
  await server.close();

  let optOut = new DevServer("test-server", "./test/stubs/", getOptions({ serverThread: false }));
  assert.equal(optOut.isThreaded, false);
  await optOut.close();
});

test("Static file responses match in both modes", async () => {
  let { threaded, single } = await inBothModes({}, (server) => request(server, "/sample"));

  assert.ok(threaded.body.startsWith("SAMPLE"));
  assert.ok(threaded.body.includes("<script "));
  assert.equal(threaded.statusCode, 200);
  assert.equal(threaded.body, single.body);
  assert.equal(threaded.headers["content-type"], single.headers["content-type"]);
});

test("404 responses match in both modes", async () => {
  let { threaded, single } = await inBothModes({}, (server) => request(server, "/this-does-not-exist"));

  assert.equal(threaded.statusCode, 404);
  assert.equal(single.statusCode, 404);
  // the reload client is injected into error pages too
  assert.ok(threaded.body.includes("<script "));
  assert.equal(threaded.body, single.body);
});

test("Redirects match in both modes", async () => {
  let { threaded, single } = await inBothModes({}, (server) => request(server, "/route1"));

  assert.equal(threaded.statusCode, 301);
  assert.equal(threaded.headers.location, "/route1/");
  assert.equal(single.statusCode, threaded.statusCode);
  assert.equal(single.headers.location, threaded.headers.location);
});

test("onRequest is proxied to the main thread", async () => {
  let options = {
    onRequest: {
      "/dynamic/:name": ({ patternGroups }) => {
        return {
          headers: { "Content-Type": "text/html" },
          body: `DYNAMIC:${patternGroups.name}`,
        };
      },
    },
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/dynamic/zach"));

  assert.ok(threaded.body.startsWith("DYNAMIC:zach"));
  // onRequest HTML still gets the live reload client injected
  assert.ok(threaded.body.includes("<script "));
  assert.equal(threaded.body, single.body);
});

test("onRequest can read build-time static content for transforms", async () => {
  let options = {
    onRequest: {
      "/sample": async ({ response }) => {
        let text = await response.text();
        return {
          headers: { "Content-Type": "text/html" },
          status: response.status,
          body: text.replace("SAMPLE", "TRANSFORMED"),
        };
      },
    },
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/sample"));

  assert.ok(threaded.body.startsWith("TRANSFORMED"));
  assert.equal(threaded.statusCode, 200);
  assert.equal(threaded.body, single.body);
});

test("onRequest response reports 404 for missing static content", async () => {
  let options = {
    onRequest: {
      "/does-not-exist": ({ response }) => {
        return {
          headers: { "Content-Type": "text/html" },
          body: `STATUS:${response.status}`,
        };
      },
    },
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/does-not-exist"));

  assert.ok(threaded.body.startsWith("STATUS:404"));
  assert.equal(threaded.body, single.body);
});

test("onRequest returning nothing falls through to static files", async () => {
  let options = {
    onRequest: {
      "/sample": () => undefined,
    },
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/sample"));

  assert.ok(threaded.body.startsWith("SAMPLE"));
  assert.equal(threaded.body, single.body);
});

test("Middleware that ends the response is proxied", async () => {
  let options = {
    middleware: [
      async function(req, res, next) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end("FROM-MIDDLEWARE");
      },
    ],
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/sample"));

  assert.ok(threaded.body.startsWith("FROM-MIDDLEWARE"));
  assert.ok(threaded.body.includes("<script "));
  assert.equal(threaded.body, single.body);
});

test("Middleware headers survive fallthrough to the server thread", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        res.setHeader("X-From-Middleware", "yes");
        next();
      },
    ],
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/sample"));

  // the middleware fell through, so the file is served by the server thread,
  // but the header the middleware set must still be present
  assert.equal(threaded.headers["x-from-middleware"], "yes");
  assert.ok(threaded.body.startsWith("SAMPLE"));
  assert.equal(threaded.headers["x-from-middleware"], single.headers["x-from-middleware"]);
  assert.equal(threaded.body, single.body);
});

test("`dotfiles` option reaches the server thread", async () => {
  let aliases = { "/junk/": "./test/stubs-passthrough-junk/" };
  let hidden = await inBothModes({ aliases }, (server) => request(server, "/junk/.htaccess"));
  let shown = await inBothModes({ aliases, dotfiles: true }, (server) => request(server, "/junk/.htaccess"));

  assert.equal(hidden.threaded.statusCode, 404);
  assert.equal(hidden.single.statusCode, 404);
  assert.equal(shown.threaded.statusCode, 200);
  assert.equal(shown.single.statusCode, 200);
});

test("`externalSymlinks` option reaches the server thread", async (t) => {
  let dir = fs.mkdtempSync("test/tmp-symlinks-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(path.resolve("test/stubs"), path.join(dir, "external"), "junction");

  let aliases = { "/linked/": `${dir}/` };
  let blocked = await inBothModes({ aliases }, (server) => request(server, "/linked/external/sample.html"));
  let served = await inBothModes({ aliases, externalSymlinks: true }, (server) => request(server, "/linked/external/sample.html"));

  assert.equal(blocked.threaded.statusCode, 404);
  assert.equal(blocked.single.statusCode, 404);
  assert.equal(served.threaded.statusCode, 200);
  assert.equal(served.single.statusCode, 200);
});

test("Aliases set before serve() reach the server thread", async () => {
  let results = {};
  for(let serverThread of [true, false]) {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({ serverThread }));
    server.setAliases({ "/aliased": "./test/stubs/sample.html" });
    server.serve(0);
    results[serverThread ? "threaded" : "single"] = await request(server, "/aliased");
    await server.close();
  }

  assert.ok(results.threaded.body.startsWith("SAMPLE"));
  assert.equal(results.threaded.body, results.single.body);
});

test("Passthrough copies reach the server thread", async () => {
  let results = {};
  for(let serverThread of [true, false]) {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({ serverThread }));
    server.setPassthroughCopies([{ url: "/no-junk/", inputPath: "./test/stubs-passthrough-junk/" }]);
    server.serve(0);
    // after serve(): sent to a running server thread
    server.setPassthroughCopies([
      { url: "/junk/", inputPath: "./test/stubs-passthrough-junk/", junk: true },
      { url: "/no-junk/", inputPath: "./test/stubs-passthrough-junk/" },
    ]);
    results[serverThread ? "threaded" : "single"] = {
      junk: await request(server, "/junk/Thumbs.db"),
      noJunk: await request(server, "/no-junk/Thumbs.db"),
    };
    await server.close();
  }

  assert.equal(results.threaded.junk.statusCode, 200);
  assert.equal(results.threaded.noJunk.statusCode, 404);
  assert.equal(results.threaded.junk.statusCode, results.single.junk.statusCode);
  assert.equal(results.threaded.noJunk.statusCode, results.single.noJunk.statusCode);
});

test("Injected scripts are served off the main thread", async () => {
  let { threaded, single } = await inBothModes({}, async (server) => {
    return {
      client: await request(server, "/.ba/reload-client.js"),
      idiomorph: await request(server, "/.ba/idiomorph.js"),
      domDiff: await request(server, "/.ba/dom-diff.js"),
    };
  });

  assert.equal(threaded.client.statusCode, 200);
  assert.equal(threaded.idiomorph.statusCode, 200);
  assert.equal(threaded.client.body, single.client.body);
  assert.equal(threaded.idiomorph.body, single.idiomorph.body);
  assert.equal(threaded.domDiff.statusCode, 200);
  assert.ok(threaded.domDiff.body.includes("function morphPage"));
  assert.equal(threaded.domDiff.body, single.domDiff.body);
});

// Serial: blocking the main thread would stall other tests in this file running at the same time
test("Requests are served while the main thread is blocked", async () => {
  // The probe has to run off the main thread, otherwise it would be blocked
  // alongside the server and the test would pass no matter what.
  const PROBE = `
import http from "node:http";
import { workerData, parentPort } from "node:worker_threads";
const { port, durationMs } = workerData;
const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
function once() {
  return new Promise((resolve) => {
    let start = Date.now();
    http.get({ hostname: "127.0.0.1", port, path: "/sample", agent }, (res) => {
      res.resume();
      res.on("end", () => resolve(Date.now() - start));
    }).on("error", () => resolve(Date.now() - start));
  });
}
let max = 0, count = 0;
let deadline = Date.now() + durationMs;
while(Date.now() < deadline) { max = Math.max(max, await once()); count++; }
parentPort.postMessage({ max, count });
`;

  const BLOCK_MS = 500;

  async function maxLatencyWhileBlocked(serverThread) {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({ serverThread }));
    server.serve(0);
    let port = await server.getPort();

    let probe = new Worker(PROBE, { eval: true, workerData: { port, durationMs: 1200 } });
    let result = new Promise((resolve) => probe.once("message", resolve));

    await new Promise((resolve) => setTimeout(resolve, 300)); // let the probe warm up

    let end = Date.now() + BLOCK_MS;
    while(Date.now() < end) {} // eslint-disable-line no-empty -- block the main thread like a build does

    let { max } = await result;
    await probe.terminate();
    await server.close();
    return max;
  }

  let threaded = await maxLatencyWhileBlocked(true);
  let single = await maxLatencyWhileBlocked(false);

  // Control: without the server thread, a request must wait out the whole block.
  // This is what keeps the assertion below honest.
  assert.ok(single >= BLOCK_MS / 2, `expected single-threaded to stall, worst request took ${single}ms`);

  // With the server thread, requests are answered during the block.
  assert.ok(threaded < BLOCK_MS / 2, `expected fast responses during the block, worst request took ${threaded}ms`);
});

async function sendRequest(server, path, { method = "GET", body } = {}) {
  let port = await server.getPort();

  return new Promise((resolve, reject) => {
    let req = http.request({ hostname: "127.0.0.1", port, path, method }, (res) => {
      res.setEncoding("utf8");
      let data = "";
      res.on("data", (chunk) => { data += chunk; });
      res.on("end", () => resolve({ statusCode: res.statusCode, body: data }));
    });
    req.on("error", reject);
    if(body) {
      req.write(body);
    }
    req.end();
  });
}

test("Request bodies are proxied to middleware", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        let chunks = [];
        req.on("data", (chunk) => chunks.push(chunk));
        req.on("end", () => {
          res.setHeader("Content-Type", "text/plain");
          res.end(`GOT:${Buffer.concat(chunks).toString()}`);
        });
      },
    ],
  };

  let { threaded, single } = await inBothModes(options, (server) => {
    return sendRequest(server, "/anything", { method: "POST", body: "hello=world" });
  });

  assert.equal(threaded.body, "GOT:hello=world");
  assert.equal(threaded.body, single.body);
});

test("A throwing middleware does not take down the server", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      function(req, res, next) {
        if(req.url === "/boom") {
          throw new Error("middleware exploded");
        }
        next();
      },
    ],
  }));
  server.serve(0);

  let failed = await sendRequest(server, "/boom");
  assert.equal(failed.statusCode, 500);

  // the server thread must survive and keep serving
  let after = await sendRequest(server, "/sample");
  assert.equal(after.statusCode, 200);
  assert.ok(after.body.startsWith("SAMPLE"));

  await server.close();
});

// Only catches hangs, so it's generous for slow CI machines
function withTimeout(promise, ms = 10000) {
  let timer;
  let timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
  });
  // A pending timer would keep the test process from exiting
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

test("getPort() rejects when every port is in use", async () => {
  let blocker = http.createServer();
  await new Promise((resolve) => blocker.listen(0, "127.0.0.1", resolve));

  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.options.portReassignmentRetryCount = 0;
  server.serve(blocker.address().port);

  await assert.rejects(withTimeout(server.getPort()), { message: /ports but they were all in use/ });
  await assert.rejects(withTimeout(server.ready()));

  await server.close();
  await new Promise((resolve) => blocker.close(resolve));
});

test("getPort() rejects when the server thread fails to start", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    https: { key: "./does-not-exist.key", cert: "./does-not-exist.cert" },
  }));
  server.serve(0);

  await assert.rejects(withTimeout(server.getPort()), { message: /exited unexpectedly/ });

  await server.close();
});

test("Streaming middleware responses reach the client before they end", async () => {
  let firstChunkReceived;
  let firstChunkPromise = new Promise((resolve) => firstChunkReceived = resolve);

  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      async function(req, res, next) {
        res.writeHead(200, { "Content-Type": "text/plain" });
        // Buffers stream through; strings are held until `end()` by the response wrapper
        res.write(Buffer.from("first"));
        await firstChunkPromise;
        res.end(Buffer.from("second"));
      },
    ],
  }));
  server.serve(0);
  let port = await server.getPort();

  let body = await withTimeout(new Promise((resolve, reject) => {
    http.get({ hostname: "127.0.0.1", port, path: "/stream" }, (res) => {
      let body = "";
      res.on("data", (chunk) => {
        body += chunk;
        firstChunkReceived();
      });
      res.on("end", () => resolve(body));
    }).on("error", reject);
  }));

  assert.equal(body, "firstsecond");

  await server.close();
});

test("Proxied middleware sees the client disconnect", async () => {
  let closed;
  let closedPromise = new Promise((resolve) => closed = resolve);

  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      function(req, res, next) {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(Buffer.from("data: hello\n\n"));
        res.on("close", closed);
      },
    ],
  }));
  server.serve(0);
  let port = await server.getPort();

  let request = http.get({ hostname: "127.0.0.1", port, path: "/events" }, (res) => {
    res.once("data", () => request.destroy());
  });
  request.on("error", () => {});

  await assert.doesNotReject(withTimeout(closedPromise));

  await server.close();
});

test("Proxied requests expose socket details to middleware", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        res.setHeader("Content-Type", "text/plain");
        res.end(`${Boolean(req.socket.remoteAddress)}`);
      },
    ],
  };

  let { threaded, single } = await inBothModes(options, (server) => request(server, "/socket"));

  assert.equal(threaded.body, "true");
  assert.equal(threaded.body, single.body);
});

test("Reloads with values that can't be cloned reach clients", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);
  let port = await server.getPort();

  let stream = await openEventStream(`http://localhost:${port}/.ba/events?page=/`);
  await stream.next("eleventy.status");
  server.reload({
    files: ["./index.njk"],
    build: {
      outputs: true,
      templates: [{ url: "/", inputPath: "./index.njk", content: "Home", data: { fn() {} } }],
    },
  });

  let reload = await withTimeout(stream.next("eleventy.reload"));
  assert.equal(reload.build.templates[0].url, "/");
  assert.deepEqual(reload.build.templates[0].data, {});

  stream.close();
  await server.close();
});

test("Event stream string writes reach the client before they end, in both modes", async () => {
  for(let serverThread of [true, false]) {
    let firstChunkReceived;
    let firstChunkPromise = new Promise((resolve) => firstChunkReceived = resolve);

    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      middleware: [
        async function(req, res, next) {
          res.writeHead(200, { "Content-Type": "text/event-stream" });
          res.write("data: first\n\n");
          await firstChunkPromise;
          res.end("data: second\n\n");
        },
      ],
    }));
    server.serve(0);
    let port = await server.getPort();

    let body = await withTimeout(new Promise((resolve, reject) => {
      http.get({ hostname: "127.0.0.1", port, path: "/events" }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          firstChunkReceived();
        });
        res.on("end", () => resolve(body));
      }).on("error", reject);
    }));

    assert.equal(body, "data: first\n\ndata: second\n\n", `serverThread: ${serverThread}`);

    await server.close();
  }
});

test("Encoded traversal to a sibling directory is refused in both modes", async () => {
  let { threaded, single } = await inBothModes({}, (server) => request(server, "/..%2fstubs-sibling%2fsecret.txt"));

  assert.equal(threaded.statusCode, 404);
  assert.equal(single.statusCode, 404);
  assert.equal(threaded.body.includes("SECRET"), false);
  assert.equal(single.body.includes("SECRET"), false);
});

async function requestThenSample(server, path) {
  let failed = await sendRequest(server, path);
  let after = await sendRequest(server, "/sample");
  return { failed, after };
}

test("A throwing middleware responds with 500 in both modes", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        if(req.url === "/boom") {
          throw new Error("middleware exploded");
        }
        next();
      },
    ],
  };

  let results = await inBothModes(options, (server) => requestThenSample(server, "/boom"));

  for(let { failed, after } of Object.values(results)) {
    assert.equal(failed.statusCode, 500);
    assert.equal(after.statusCode, 200);
  }
});

test("A rejection after an un-awaited next() responds with 500 in both modes", async () => {
  let options = {
    middleware: [
      async function(req, res, next) {
        next();
      },
      async function(req, res, next) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if(req.url === "/boom") {
          throw new Error("async middleware exploded");
        }
        next();
      },
    ],
  };

  let results = await inBothModes(options, (server) => requestThenSample(server, "/boom"));

  for(let { failed, after } of Object.values(results)) {
    assert.equal(failed.statusCode, 500);
    assert.equal(after.statusCode, 200);
  }
});

test("An invalid onRequest return value responds with 500 in both modes", async () => {
  let options = {
    onRequest: {
      "/bad": () => 42,
    },
  };

  let results = await inBothModes(options, (server) => requestThenSample(server, "/bad"));

  for(let { failed, after } of Object.values(results)) {
    assert.equal(failed.statusCode, 500);
    assert.equal(after.statusCode, 200);
  }
});

test("Built-in 404 page in both modes", async () => {
  let results = await inBothModes({}, (server) => request(server, "/missing&page"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 404);
    assert.equal(result.headers["content-type"], "text/html; charset=utf-8");
    assert.equal(result.headers["content-security-policy"], undefined);
    assert.ok(result.body.includes("<pre>Cannot GET /missing&amp;page</pre>"));
    assert.ok(result.body.includes("<script "));
  }
});

test("Built-in 404 page has no body for HEAD requests in both modes", async () => {
  let results = await inBothModes({}, (server) => sendRequest(server, "/missing", { method: "HEAD" }));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 404);
    assert.equal(result.body, "");
  }
});

test("Middleware that sets a body without ending gets a 500 page in both modes", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        res.body = "unfinished";
        next();
      },
    ],
  };

  let results = await inBothModes(options, (server) => request(server, "/missing"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 500);
    assert.ok(result.body.includes("A response was never written to the stream."));
  }
});

async function inBothModesWithErrorPages(options, fn, dir = "./test/stubs-error-pages/") {
  let results = {};
  for(let serverThread of [true, false]) {
    let server = new DevServer("test-server", dir, getOptions(
      Object.assign({}, options, { serverThread })
    ));
    server.serve(0);
    try {
      results[serverThread ? "threaded" : "single"] = await fn(server);
    } finally {
      await server.close();
    }
  }
  return results;
}

test("Custom 404.html in both modes", async () => {
  let results = await inBothModesWithErrorPages({}, (server) => request(server, "/missing"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 404);
    assert.ok(result.body.includes("CUSTOM-404"));
    assert.ok(result.body.includes("<script "));
  }
});

test("Custom 500.html for a throwing middleware in both modes", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        throw new Error("middleware exploded");
      },
    ],
  };

  let results = await inBothModesWithErrorPages(options, (server) => request(server, "/sample"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 500);
    assert.ok(result.body.includes("CUSTOM-500"));
    assert.ok(result.body.includes("<script "));
  }
});

test("Custom 500.html for a body that was never written in both modes", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        res.body = "unfinished";
        next();
      },
    ],
  };

  // A `404.html` would win here, so this directory only has `500.html`
  let results = await inBothModesWithErrorPages(options, (server) => request(server, "/missing"), "./test/stubs-500-only/");

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 500);
    assert.ok(result.body.includes("CUSTOM-500"));
  }
});

test("Built-in 500 page shows the error message in both modes", async () => {
  let options = {
    middleware: [
      function(req, res, next) {
        throw new Error("middleware <exploded>");
      },
    ],
  };

  let results = await inBothModes(options, (server) => request(server, "/sample"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 500);
    assert.ok(result.body.includes("<pre>middleware &lt;exploded&gt;</pre>"));
  }
});

test("Wrong-case URLs are a 404 in both modes", async () => {
  let { threaded, single } = await inBothModes({}, (server) => request(server, "/SAMPLE"));

  assert.equal(threaded.statusCode, 404);
  assert.equal(single.statusCode, 404);
});

test("Injected scripts and live reload are served under pathPrefix in both modes", async () => {
  let results = await inBothModes({ pathPrefix: "/prefix/" }, async (server) => {
    let page = await request(server, "/prefix/sample");
    let client = await request(server, "/prefix/.ba/reload-client.js");
    let legacyClient = await request(server, "/.ba/reload-client.js");
    let idiomorph = await request(server, "/prefix/.ba/idiomorph.js");
    let domDiff = await request(server, "/prefix/.ba/dom-diff.js");

    let port = await server.getPort();
    let stream = await openEventStream(`http://localhost:${port}/prefix/.ba/events`);
    let opened = (await stream.next())?.status === "connected";
    stream.close();

    return { page, client, legacyClient, idiomorph, domDiff, opened };
  });

  for(let { page, client, legacyClient, idiomorph, domDiff, opened } of Object.values(results)) {
    assert.ok(page.body.includes(`src="/prefix/.ba/reload-client.js"`));
    assert.equal(client.statusCode, 200);
    assert.ok(client.body.includes("class ReloadClient"));
    assert.equal(legacyClient.statusCode, 200);
    assert.equal(idiomorph.statusCode, 200);
    assert.equal(domDiff.statusCode, 200);
    assert.ok(domDiff.body.includes("function morphPage"));
    assert.ok(opened);
  }
});

test("Error pages load the reload client from a file, not inline, in both modes", async () => {
  let results = await inBothModes({}, (server) => request(server, "/missing"));

  for(let result of Object.values(results)) {
    assert.equal(result.statusCode, 404);
    assert.ok(result.body.includes(`src="/.ba/reload-client.js"`));
    assert.equal(result.body.includes("class ReloadClient"), false);
  }
});

test("Middleware can proxy a request body to a backend in both modes", async () => {
  let backend = http.createServer((req, res) => {
    let chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => res.end(`BACKEND:${req.method}:${Buffer.concat(chunks).toString()}`));
  });
  await new Promise((resolve) => backend.listen(0, "127.0.0.1", resolve));
  let backendPort = backend.address().port;

  let options = {
    middleware: [
      // Like `http-proxy`: pipe the request out, and give up if it reports being aborted
      function(req, res, next) {
        let proxyReq = http.request({ hostname: "127.0.0.1", port: backendPort, method: req.method, path: req.url, headers: req.headers }, (proxyRes) => {
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          proxyRes.pipe(res);
        });
        proxyReq.on("error", () => res.end("PROXY ERROR"));
        req.on("aborted", () => proxyReq.destroy());
        req.pipe(proxyReq);
      },
    ],
  };

  let results = await inBothModes(options, (server) => withTimeout(sendRequest(server, "/api/contact", { method: "POST", body: "name=Zach" })));

  // Keep-alive connections would otherwise hold the test process open
  backend.closeAllConnections();
  await new Promise((resolve) => backend.close(resolve));

  for(let result of Object.values(results)) {
    assert.equal(result.body, "BACKEND:POST:name=Zach");
  }
});
