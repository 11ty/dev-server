import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { ReloadClient } from "../client/reload-client.js";

ReloadClient.IDIOMORPH_URL = import.meta.resolve("idiomorph");
ReloadClient.DOM_DIFF_URL = import.meta.resolve("@11ty/dom-diff");

const GLOBALS = ["window", "document", "DOMParser", "Node", "NodeFilter", "Element", "Document", "CSS", "customElements", "CustomEvent"];

// Loads `html` into a fresh global DOM; tests are serial since the client reads globals.
function load(html) {
  let window = new Window({ url: "http://localhost/" });
  window.document.write(html);
  for(let key of GLOBALS) {
    globalThis[key] = key === "window" ? window : window[key];
  }
  return window.document;
}

// Applies `html` as an in-place update to the current page (served as `previousContent`) and returns any full reloads it asked for.
async function morph(html, previousContent) {
  let reloads = [];
  let originalReload = ReloadClient.reload;
  ReloadClient.reload = ({ via }) => {
    reloads.push(via);
    return true;
  };

  try {
    await ReloadClient.reloadTypes.default([], {
      outputs: true,
      templates: [{ url: "/", inputPath: "./index.njk", content: html, previousContent }],
    });
  } finally {
    ReloadClient.reload = originalReload;
  }
  return reloads;
}

afterEach(async () => {
  await globalThis.window?.happyDOM.close();
  for(let key of GLOBALS) {
    delete globalThis[key];
  }
});

test("Client: in-place updates reload the page when a `<script>` is added or modified", async () => {
  load(`<!doctype html><body></body>`);
  assert.deepEqual(await morph(`<!doctype html><body><script>let a = 1;</script></body>`), ["<script> added"]);

  load(`<!doctype html><body><script>let a = 1;</script></body>`);
  assert.deepEqual(await morph(`<!doctype html><body><script>let a = 2;</script></body>`), ["<script> modified"]);
});

test("Client: in-place updates keep the cache-busting param", async () => {
  let doc = load(`<!doctype html><head><link rel="stylesheet" href="/style.css?_bust=123"></head><body></body>`);
  await morph(`<!doctype html><head><link rel="stylesheet" href="/style.css"></head><body></body>`);

  assert.equal(doc.querySelector("link").getAttribute("href"), "/style.css?_bust=123");
});

test("Client: in-place updates compare with the served HTML", async () => {
  let source = `<!doctype html><html lang="en"><body></body></html>`;
  let doc = load(source);
  doc.documentElement.setAttribute("data-theme", "dark");
  await morph(`<!doctype html><html lang="fr"><body></body></html>`, source);

  assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(doc.documentElement.getAttribute("lang"), "fr");
});

test("Client: in-place updates keep the siblings after a focused element whose parent was replaced", async () => {
  let source = `<!doctype html><body><main><h1 id="one">One</h1><div><p id="note">Body</p></div></main></body>`;
  let doc = load(source);
  // e.g. an edit button a page script added to the heading
  let button = doc.createElement("button");
  doc.querySelector("h1").append(button);
  button.focus();
  await morph(`<!doctype html><body><main><h1 id="two">Two</h1><div><p id="note">Body</p></div></main></body>`, source);

  assert.equal(doc.querySelector("h1").id, "two");
  assert.equal(doc.querySelector("main > div > p")?.textContent, "Body");
});

test("Client: in-place updates reload the page when the morph drops content", async () => {
  load(`<!doctype html><body><div inert></div><section><p id="note">Body</p></section></body>`);
  assert.deepEqual(await morph(`<!doctype html><body><div inert><p id="note">Body</p></div></body>`), ["domdiff dropped content"]);

  load(`<!doctype html><body><section><p id="note">Body</p></section></body>`);
  assert.deepEqual(await morph(`<!doctype html><body><div><p id="note">Body</p></div></body>`), []);
});

// Records full reloads instead of navigating.
function stubNavigation() {
  let navigations = [];
  globalThis.location = globalThis.window.location;
  globalThis.navigation = globalThis.window.navigation = { navigate: (url) => navigations.push(url) };
  return navigations;
}

test("Client: a page script can block a full reload, which is tried again at the next rebuild", async () => {
  let doc = load(`<!doctype html><body></body>`);
  let navigations = stubNavigation();
  let details = [];
  let block = (e) => {
    details.push(e.detail);
    e.preventDefault();
  };
  doc.addEventListener("buildawesome:beforefullreload", block);

  try {
    assert.equal(ReloadClient.reload({ via: "css" }), false);
    assert.deepEqual(details, [{ via: "css" }]);
    assert.deepEqual(navigations, []);

    // Still blocked: the rebuild goes on as usual
    let client = new ReloadClient();
    await client.onreload({ subtype: "default", files: [], build: { outputs: true, templates: [], passthrough: [] }, buildId: "b2" });
    assert.deepEqual(navigations, []);
    assert.deepEqual(ReloadClient.blockedReload, { via: "css" });

    doc.removeEventListener("buildawesome:beforefullreload", block);
    await client.onreload({ subtype: "default", files: [], build: { outputs: true, templates: [], passthrough: [] }, buildId: "b3" });
    assert.equal(navigations.length, 1);
    assert.equal(ReloadClient.blockedReload, undefined);
  } finally {
    ReloadClient.blockedReload = undefined;
    delete globalThis.navigation;
    delete globalThis.location;
  }
});
