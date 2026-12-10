import test from "node:test";
import assert from "node:assert/strict";
import http from "http";
import DevServer from "../server.js";
import { openEventStream } from "./helpers/eventStream.js";

function getOptions(options = {}) {
  options.logger = {
    info: function() {},
    log: function() {},
    error: function() {},
  };
  options.portReassignmentRetryCount = 100;
  return options;
}

// Available status codes can be found here: http.STATUS_CODES
const successCodes = new Set([
  200, // OK
  206, // Partial Content
]);

async function makeRequestTo(server, path, extras = {}) {
  let port = await server.getPort();

  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port,
      path,
      method: 'GET',
      ...extras
    };

    http.get(options, (res) => {
      const { statusCode } = res;
      if(!successCodes.has(statusCode)) {
        return reject(new Error("Invalid status code" + statusCode));
      }

      res.setEncoding('utf8');

      let rawData = '';
      res.on('data', (chunk) => { rawData += chunk; });
      res.on('end', () => {
        assert.ok( true );
        resolve(rawData);
      });
    }).on('error', reject);
  })
}

async function fetchHeadersForRequest(server, path, extras) {
  let port = await server.getPort();

  return new Promise((resolve, reject) => {
    const options = {
      hostname: 'localhost',
      port,
      path,
      method: 'GET',
      ...extras,
    };

    http.get(options, (res) => {
      const { statusCode } = res;
      if (!successCodes.has(statusCode)) {
        return reject(new Error("Invalid status code " + statusCode));
      }

      let headers = res.headers;
      resolve(headers);

    }).on('error', reject);
  })
}

test("Standard request", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("SAMPLE"));

  await server.close();  
});

test("One sync middleware", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      function(req, res, next) {
        return next();
      }
    ],
  }));

  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("SAMPLE"));

  await server.close();
});

test("Two sync middleware", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      function(req, res, next) {
        return next();
      },
      function(req, res, next) {
        return next();
      }
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("SAMPLE"));

  await server.close();
});

test("One async middleware", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      async function(req, res, next) {
        return next();
      }
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("SAMPLE"));

  await server.close();
});

test("Two async middleware", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      async function(req, res, next) {
        return next();
      },
      async function(req, res, next) {
        return next();
      }
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("SAMPLE"));

  await server.close();
});

test("Async middleware that writes", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    // enabled: false,
    middleware: [
      async function(req, res, next) {
        let data = await new Promise((resolve) => {
          setTimeout(() => {
            resolve("Injected")
          }, 10);
        });

        res.writeHead(200, {
          "Content-Type": "text/html",
        });
        res.write("Injected");
        res.end();
      },
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("Injected"));

  await server.close();
});

test("Second async middleware that writes", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    // enabled: false,
    middleware: [
      async function(req, res, next) {
        await new Promise((resolve) => {
          setTimeout(() => {
            resolve()
          }, 10);
        });

        next()
      },
      async function(req, res, next) {
        let data = await new Promise((resolve) => {
          setTimeout(() => {
            resolve("Injected")
          }, 10);
        });

        res.writeHead(200, {
          "Content-Type": "text/html",
        });
        res.write(data);
        res.end();
      },
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("Injected"));

  await server.close();
});


test("Second middleware that consumes first middleware response body, issue #29", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    // enabled: false,
    middleware: [
      async function(req, res, next) {
        res.writeHead(200, {"Content-Type": "text/html"});
        res.write("First ");

        next()
      },
      async function(req, res, next) {
        res.body += "Second ";
        // No need for `next()` when you do `end()`
        res.end();
      },
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("First Second "));

  await server.close();
});

test("Two middlewares, end() in the first, skip the second", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    // enabled: false,
    middleware: [
      async function(req, res, next) {
        res.writeHead(200, {"Content-Type": "text/html"});
        res.write("First ");
        res.end();
      },
      async function(req, res, next) {
        res.body += "Second ";

        next();
      },
    ],
  }));
  server.serve(0);

  let data = await makeRequestTo(server, "/sample");
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("First "));
  assert.ok(!data.startsWith("First Second "));

  await server.close();
});

test("Fun unicode paths", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);

  let data = await makeRequestTo(server, encodeURI(`/zach’s.html`));
  assert.ok(data.includes("<script "));
  assert.ok(data.startsWith("This is a test"));

  await server.close();
});

test("Content-Type header via middleware", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    middleware: [
      function (req, res, next) {
        if (/.*\.php$/.test(req.url)) {
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
        }

        next();
      }
    ]
  }));
  server.serve(0);

  let data = await fetchHeadersForRequest(server, encodeURI(`/index.php`));
  assert.ok(data['content-type'] === 'text/html; charset=utf-8');

  await server.close();
});

test("Content-Range request", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);

  const options = { headers: { Range: "bytes=0-48" } };
  let headers = await fetchHeadersForRequest(server, `/index.html`, options);
  assert.ok("accept-ranges" in headers);
  assert.ok(headers["accept-ranges"] === "bytes");
  assert.ok("content-range" in headers);
  assert.ok(headers["content-range"].startsWith("bytes 0-48/"));

  let data = await makeRequestTo(server, `/index.html`, options);
  assert.equal(data.length, 49);

  await server.close();
});

test("Content-Range request multiple is handled as full", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);

  const options = { headers: { Range: "bytes=0-10,20-30" } };
  let headers = await fetchHeadersForRequest(server, `/index.html`, options);
  assert.ok("accept-ranges" in headers);
  assert.ok(headers["accept-ranges"] === "bytes");

  await server.close();
});

test("Content-Range request invalid", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);

  const options = { headers: { Range: "bytes=xxx" } };
  let data = await fetchHeadersForRequest(server, `/index.html`, options);
  assert.ok("accept-ranges" in data);
  assert.ok(data["accept-ranges"] === "bytes");

  await server.close();
});

test("Content-Range request invalid reversed is handled as full", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);
  const options = { headers: { Range: "bytes=100-0" } };
  let headers = await fetchHeadersForRequest(server, `/index.html`, options);
  assert.equal("content-range" in headers, false);
  await server.close();
})

test("Content-Range request unsatisfiable", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);
  const options = { headers: { Range: "bytes=999999-" } };
  await assert.rejects(() => fetchHeadersForRequest(server, `/index.html`, options), {
    message: 'Invalid status code 416'
  })
  await server.close();
})

test("Standard request does not include range headers", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions()
  );
  server.serve(0);

  let data = await fetchHeadersForRequest(server, `/index.html`);
  assert.equal("accept-ranges" in data, false);
  assert.equal("content-range" in data, false);

  await server.close();
});

test("Setting default response headers", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions({
      headers: {
        "access-control-allow-origin": "*",
        "x-foo": "y-bar",
      }
    })
  );
  server.serve(0);

  let data = await fetchHeadersForRequest(server, "/index.html");
  assert.ok(data["access-control-allow-origin"] === "*");
  assert.ok(data["x-foo"] === "y-bar");

  await server.close();
});

test("Default response headers cannot overwrite content-type", async () => {
  let server = new DevServer(
    "test-server",
    "./test/stubs/",
    getOptions({
      headers: {
        "Content-Type": "text/plain",
      }
    })
  );
  server.serve(0);

  let data = await fetchHeadersForRequest(server, "/index.html");
  assert.ok(data["content-type"].startsWith("text/html"));

  await server.close();
});

function withResolvers() {
  let resolve;
  let reject;
  let promise = new Promise(res => resolve = res, rej => reject = rej);
  return {
    promise, resolve, reject
  };
}

test("Live reload event stream", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);

  let port = await server.getPort();
  assert.ok(port > 0);

  let stream = await openEventStream(`http://localhost:${port}/.ba/events`);

  try {
    assert.equal(stream.res.headers.get("content-type"), "text/event-stream");

    let e1Data = await stream.next();

    let e2Promise = stream.next();
    server.sendUpdateNotification({
      type: "eleventy.msg",
      data: "TESTING"
    });
    let e2Data = await e2Promise;

    // The server thread reports its client count asynchronously
    let deadline = Date.now() + 2000;
    while(server.updateServer?.clients?.size !== 1 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal( server.updateServer?.clients?.size, 1);
    assert.ok(e1Data);
    assert.ok(e2Data);

    assert.equal(e1Data.type, "eleventy.status");
    assert.equal(e1Data.status, "connected");

    assert.equal(e2Data.type, "eleventy.msg");
    assert.equal(e2Data.data, "TESTING");
  } finally {
    stream.close();
    await server.close();
  }
});

test("Live reload buildId, sent on connect and bumped by each reload", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);

  let port = await server.getPort();

  let stream = await openEventStream(`http://localhost:${port}/.ba/events`);

  let connected = await stream.next();
  assert.equal(connected.status, "connected");
  // a client reconnecting with this id missed nothing
  assert.equal(connected.buildId, server.buildId);

  let reloadedPromise = stream.next();
  server.reload({ subtype: "css", files: [] });
  let reloaded = await reloadedPromise;

  assert.equal(reloaded.type, "eleventy.reload");
  assert.equal(reloaded.buildId, server.buildId);
  assert.notEqual(reloaded.buildId, connected.buildId);

  // a client connecting after the reload sees the new id
  let stream2 = await openEventStream(`http://localhost:${port}/.ba/events`);
  let reconnected = await stream2.next();
  assert.equal(reconnected.buildId, reloaded.buildId);

  stream.close();
  stream2.close();
  await server.close();
});

test("Live reload uses a buildId passed to reload", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions());
  server.serve(0);

  let port = await server.getPort();

  let stream = await openEventStream(`http://localhost:${port}/.ba/events`);
  await stream.next();

  let reloadedPromise = stream.next();
  server.reload({ buildId: "core-build-1", subtype: "css", files: [] });
  let reloaded = await reloadedPromise;

  assert.equal(reloaded.buildId, "core-build-1");
  assert.equal(server.buildId, "core-build-1");

  stream.close();
  await server.close();
});

test("Live reload buildId is unique per server instance", async () => {
  let first = new DevServer("test-server", "./test/stubs/", getOptions());
  let second = new DevServer("test-server", "./test/stubs/", getOptions());

  // a restart never matches, so clients do reload
  assert.notEqual(first.buildId, second.buildId);
});

for(let serverThread of [true, false]) {
  test(`liveReload include limits the client to matching pages (serverThread: ${serverThread})`, async () => {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      liveReload: { include: ["/route1/*", "/sample"] },
    }));
    server.serve(0);

    assert.ok((await makeRequestTo(server, "/route1/")).includes("<script "));
    assert.ok((await makeRequestTo(server, "/sample")).includes("<script "));
    assert.ok(!(await makeRequestTo(server, "/route2.html")).includes("<script "));

    await server.close();
  });

  test(`liveReload exclude skips matching pages (serverThread: ${serverThread})`, async () => {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      liveReload: { exclude: ["/sample"] },
    }));
    server.serve(0);

    assert.ok(!(await makeRequestTo(server, "/sample")).includes("<script "));
    assert.ok((await makeRequestTo(server, "/route2.html")).includes("<script "));

    await server.close();
  });

  test(`liveReload exclude wins over include (serverThread: ${serverThread})`, async () => {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      liveReload: { include: ["/route1/*"], exclude: ["/route1/custom-index.html"] },
    }));
    server.serve(0);

    assert.ok((await makeRequestTo(server, "/route1/")).includes("<script "));
    assert.ok(!(await makeRequestTo(server, "/route1/custom-index.html")).includes("<script "));

    await server.close();
  });

  test(`liveReload: true injects on every page (serverThread: ${serverThread})`, async () => {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      liveReload: true,
    }));
    server.serve(0);

    assert.ok((await makeRequestTo(server, "/route1/")).includes("<script "));
    assert.ok((await makeRequestTo(server, "/sample")).includes("<script "));

    await server.close();
  });

  test(`liveReload: false skips the client (serverThread: ${serverThread})`, async () => {
    let server = new DevServer("test-server", "./test/stubs/", getOptions({
      serverThread,
      liveReload: false,
    }));
    server.serve(0);

    assert.ok(!(await makeRequestTo(server, "/sample")).includes("<script "));

    await server.close();
  });
}

test("liveReload patterns are relative to pathPrefix", async () => {
  let server = new DevServer("test-server", "./test/stubs/", getOptions({
    pathPrefix: "/pfx/",
    liveReload: { include: ["/sample", "/route2.html"], exclude: ["/route2.html"] },
  }));
  server.serve(0);

  assert.ok((await makeRequestTo(server, "/pfx/sample")).includes("<script "));
  assert.ok(!(await makeRequestTo(server, "/pfx/route2.html")).includes("<script "));

  await server.close();
});
