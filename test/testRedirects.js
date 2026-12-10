import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import DevServer from "../server.js";

function getServer(options = {}) {
  let server = new DevServer("test-server", "./test/stubs-redirects/", {
    logger: { info() {}, log() {}, error() {} },
    portReassignmentRetryCount: 100,
    redirects: "netlify",
    ...options,
  });
  server.serve(0);
  return server;
}

// `fetch` sends `sec-fetch-mode: cors`, which skips live reload injection
async function request(server, path) {
  let port = await server.getPort();
  return new Promise((resolve, reject) => {
    http.get({ hostname: "localhost", port, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => body += chunk);
      res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location, body }));
    }).on("error", reject);
  });
}

for(let serverThread of [true, false]) {
  test(`Netlify redirects (serverThread: ${serverThread})`, async (t) => {
    let server = getServer({ serverThread });
    t.after(() => server.close());

    assert.equal((await request(server, "/old")).location, "/new.html");
    assert.equal((await request(server, "/old")).status, 302);

    let splat = await request(server, "/news/2024/02/my-story/?ref=feed");
    assert.equal(splat.status, 301);
    assert.equal(splat.location, "/blog/2024/02/my-story?ref=feed");

    let query = await request(server, "/store?id=123");
    assert.equal(query.location, "/products/123?id=123");
    assert.equal((await request(server, "/store")).status, 404);

    // Shadowed by an existing file
    let shadowed = await request(server, "/exists.html");
    assert.equal(shadowed.status, 200);
    assert.match(shadowed.body, /Exists/);

    let forced = await request(server, "/forced.html");
    assert.equal(forced.status, 200);
    assert.match(forced.body, /New/);

    let rewrite = await request(server, "/app/some/route");
    assert.equal(rewrite.status, 200);
    assert.match(rewrite.body, /App/);
    assert.match(rewrite.body, /reload-client\.js/);

    let gone = await request(server, "/gone");
    assert.equal(gone.status, 404);
    assert.match(gone.body, /Custom 404/);

    assert.equal((await request(server, "/external")).location, "https://example.com/");

    // Proxies and conditions are skipped
    assert.equal((await request(server, "/proxy/a")).status, 404);
    assert.equal((await request(server, "/geo")).status, 404);
  });
}

test("Redirects are off by default", async () => {
  let server = getServer({ redirects: false });
  assert.equal((await request(server, "/old")).status, 404);
  await server.close();
});

test("Unknown redirects adapter throws", () => {
  assert.throws(() => new DevServer("test-server", "./test/stubs-redirects/", { redirects: "nope" }), /Unknown `redirects` adapter/);
});
