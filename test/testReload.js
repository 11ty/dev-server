import test from "node:test";
import assert from "node:assert/strict";
import DevServer from "../server.js";
import { ReloadClient } from "../client/reload-client.js";

function getServer(options = {}) {
  let server = new DevServer("test-server", "./test/stubs/", {
    logger: {
      info: function() {},
      log: function() {},
      error: function() {},
    },
    ...options,
  });

  let notifications = [];
  server.sendUpdateNotification = (obj) => {
    notifications.push(obj);
  };

  return { server, notifications };
}

function getTemplates() {
  return [
    { url: "/", inputPath: "./index.njk", content: "Home" },
    { url: "/about/", inputPath: "./about.njk", content: "About" },
  ];
}

test("reload() filters templates by `files` without `build.outputs`", async () => {
  let { server, notifications } = getServer();

  server.reload({
    files: ["./about.njk"],
    build: { templates: getTemplates() },
  });

  assert.deepEqual(notifications[0].build.templates.map(({ url }) => url), ["/about/"]);

  await server.close();
});

test("reload() sends all templates with `build.outputs`", async () => {
  let { server, notifications } = getServer();

  server.reload({
    files: ["./_data/site.json"],
    build: { outputs: true, templates: getTemplates() },
  });

  assert.deepEqual(notifications[0].build.templates.map(({ url }) => url), ["/", "/about/"]);

  await server.close();
});

test("reload() sends no templates without `build.outputs` when domDiff is disabled", async () => {
  let { server, notifications } = getServer({ domDiff: false });

  server.reload({
    files: ["./about.njk"],
    build: { templates: getTemplates() },
  });

  assert.deepEqual(notifications[0].build.templates, []);

  await server.close();
});

test("reload() sends templates without content with `build.outputs` when domDiff is disabled", async () => {
  let { server, notifications } = getServer({ domDiff: false });

  server.reload({
    files: ["./_data/site.json"],
    build: { outputs: true, templates: getTemplates() },
  });

  assert.deepEqual(notifications[0].build.templates, [
    { url: "/", inputPath: "./index.njk", outputPath: undefined },
    { url: "/about/", inputPath: "./about.njk", outputPath: undefined },
  ]);

  await server.close();
});

test("Client: legacy build morphs a matching template from `files`", () => {
  let result = ReloadClient.getReloadAction(["./about.njk"], { templates: getTemplates() }, "/about/");
  assert.equal(result.action, "morph");
  assert.deepEqual(result.templates.map(({ url }) => url), ["/about/"]);
});

test("Client: legacy build reloads when the template input is not in `files`", () => {
  let result = ReloadClient.getReloadAction(["./_data/site.json"], { templates: getTemplates() }, "/about/");
  assert.deepEqual(result, { action: "reload", via: "ineligible domdiff" });
});

test("Client: outputs build morphs a matching template regardless of `files`", () => {
  let result = ReloadClient.getReloadAction(["./_data/site.json"], { outputs: true, templates: getTemplates() }, "/about/");
  assert.equal(result.action, "morph");
  assert.deepEqual(result.templates.map(({ url }) => url), ["/about/"]);
});

test("Client: outputs build reloads for changed passthrough copy", () => {
  let result = ReloadClient.getReloadAction(["./img.png"], { outputs: true, templates: [], passthrough: ["/img.png"] }, "/about/");
  assert.deepEqual(result, { action: "reload", via: "passthrough copy" });
});

test("Client: outputs build does nothing when this page did not change", () => {
  let result = ReloadClient.getReloadAction(["./index.njk"], { outputs: true, templates: getTemplates().slice(0, 1), passthrough: [] }, "/about/");
  assert.deepEqual(result, { action: "none" });
});

test("Client: outputs build prefers morphing over passthrough reload", () => {
  let result = ReloadClient.getReloadAction([], { outputs: true, templates: getTemplates(), passthrough: ["/img.png"] }, "/");
  assert.equal(result.action, "morph");
});

test("Client: matches a template when the pathname ends in `index.html`", () => {
  let result = ReloadClient.getReloadAction([], { outputs: true, templates: getTemplates() }, "/about/index.html");
  assert.deepEqual(result.templates.map(({ url }) => url), ["/about/"]);
});

test("Client: matches a template when the pathname has no trailing slash", () => {
  let result = ReloadClient.getReloadAction([], { outputs: true, templates: getTemplates() }, "/about");
  assert.deepEqual(result.templates.map(({ url }) => url), ["/about/"]);
});

test("Client: matches a template with a percent-encoded pathname", () => {
  let templates = [{ url: "/café/", inputPath: "./café.njk", content: "Café" }];
  let result = ReloadClient.getReloadAction([], { outputs: true, templates }, "/caf%C3%A9/");
  assert.deepEqual(result.templates.map(({ url }) => url), ["/café/"]);
});

test("Client: outputs build reloads a changed page when domDiff is disabled", () => {
  let templates = getTemplates().map(({ url, inputPath }) => ({ url, inputPath }));
  let result = ReloadClient.getReloadAction([], { outputs: true, templates }, "/about/");
  assert.deepEqual(result, { action: "reload", via: "domdiff disabled" });
});

test("Client: outputs build does nothing for an untouched page when domDiff is disabled", () => {
  let templates = getTemplates().slice(0, 1).map(({ url, inputPath }) => ({ url, inputPath }));
  let result = ReloadClient.getReloadAction([], { outputs: true, templates, passthrough: [] }, "/about/");
  assert.deepEqual(result, { action: "none" });
});

test("Client: normalizePath", () => {
  assert.equal(ReloadClient.normalizePath("/"), "/");
  assert.equal(ReloadClient.normalizePath("/index.html"), "/");
  assert.equal(ReloadClient.normalizePath("/about"), "/about");
  assert.equal(ReloadClient.normalizePath("/about/"), "/about");
  assert.equal(ReloadClient.normalizePath("/about/index.html"), "/about");
  assert.equal(ReloadClient.normalizePath("/caf%C3%A9/"), "/café");
  assert.equal(ReloadClient.normalizePath("/café/"), "/café");
  assert.equal(ReloadClient.normalizePath("/about.html"), "/about.html");
});

test("Client: getEventsUrl keeps pathPrefix from the script URL", () => {
  assert.equal(ReloadClient.getEventsUrl("http://localhost:8080/about/", "http://localhost:8080/.ba/reload-client.js"), "http://localhost:8080/.ba/events?page=%2Fabout%2F");
  assert.equal(ReloadClient.getEventsUrl("https://example.test/prefix/about/", "https://example.test/prefix/.ba/reload-client.js?v=1"), "https://example.test/prefix/.ba/events?page=%2Fprefix%2Fabout%2F");
});
