import test, { afterEach } from "node:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import { morphPage, dispatchBeforeReload, dispatchReload, dispatchBeforeFullReload } from "../with-idiomorph.js";

const GLOBALS = ["window", "document", "DOMParser", "Node", "NodeFilter", "Element", "Document", "CSS", "customElements", "CustomEvent"];

// Loads `html` into a fresh global DOM; tests are serial since the package reads globals.
function load(html) {
  let window = new Window({ url: "http://localhost/" });
  window.document.write(html);
  for(let key of GLOBALS) {
    globalThis[key] = key === "window" ? window : window[key];
  }
  return window.document;
}

// Updates the current page (served as `previousHtml`) in place and returns the script changes it reported.
function morph(html, previousHtml, options = {}) {
  let changes = [];
  morphPage({ html, previousHtml, cacheBustParam: "_bust", onScriptChange: (change) => changes.push(change), ...options });
  return changes;
}

afterEach(async () => {
  await globalThis.window?.happyDOM.close();
  for(let key of GLOBALS) {
    delete globalThis[key];
  }
});

test("Morph: syncs `<html>` attributes (#6)", () => {
  let doc = load(`<!doctype html><html lang="en" class="old"><body><p>Before</p></body></html>`);
  let changes = morph(`<!doctype html><html lang="fr" data-theme="dark"><body><p>After</p></body></html>`);

  assert.equal(doc.documentElement.getAttribute("lang"), "fr");
  assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(doc.documentElement.hasAttribute("class"), false);
  assert.equal(doc.querySelector("p").textContent, "After");
  assert.deepEqual(changes, []);
});

test("Morph: works when the markup omits `</html>`", () => {
  let doc = load(`<!doctype html><title>Before</title><p>Before`);
  morph(`<!doctype html><title>After</title><p>After`);

  assert.equal(doc.title, "After");
  assert.equal(doc.querySelector("p").textContent, "After");
  assert.equal(doc.querySelectorAll("html, head, body").length, 3);
});

test("Morph: keeps a `<link>` whose only change is a removed cache-busting param (#18)", () => {
  let doc = load(`<!doctype html><head><link rel="stylesheet" href="/style.css?_bust=123"></head><body></body>`);
  let link = doc.querySelector("link");
  morph(`<!doctype html><head><link rel="stylesheet" href="/style.css"></head><body></body>`);

  assert.equal(doc.querySelector("link"), link);
  assert.equal(link.getAttribute("href"), "/style.css?_bust=123");
});

test("Morph: updates a `<link>` that gains or loses its `href`", () => {
  let doc = load(`<!doctype html><head><link rel="preload" as="font" href="/font.woff2"></head><body></body>`);
  let changes = morph(`<!doctype html><head><link rel="preload" as="font"></head><body><p>After</p></body>`);
  assert.equal(doc.querySelector("link").hasAttribute("href"), false);
  assert.equal(doc.querySelector("p")?.textContent, "After");
  assert.deepEqual(changes, []);

  doc = load(`<!doctype html><head><link rel="preload" as="font"></head><body></body>`);
  morph(`<!doctype html><head><link rel="preload" as="font" href="/font.woff2"></head><body><p>After</p></body>`);
  assert.equal(doc.querySelector("link").getAttribute("href"), "/font.woff2");
  assert.equal(doc.querySelector("p")?.textContent, "After");
});

test("Morph: keeps stylesheets inserted via script", () => {
  let doc = load(`<!doctype html><head><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/component.css"></head><body></body>`);
  morph(`<!doctype html><head><link rel="stylesheet" href="/style.css"></head><body></body>`);

  assert.deepEqual([...doc.querySelectorAll("link")].map(link => link.getAttribute("href")), ["/style.css", "/component.css"]);
});

test("Morph: doesn’t update or remove `data-buildawesome-preserve` elements", () => {
  let doc = load(`<!doctype html><body><div data-buildawesome-preserve>Client</div><p>Before</p><aside data-buildawesome-preserve>Client</aside></body>`);
  morph(`<!doctype html><body><div data-buildawesome-preserve>Server</div><p>After</p></body>`);

  assert.equal(doc.querySelector("div").textContent, "Client");
  assert.equal(doc.querySelector("aside")?.textContent, "Client");
  assert.equal(doc.querySelector("p").textContent, "After");
});

test("Morph: doesn’t update `inert` elements", () => {
  let doc = load(`<!doctype html><body><div inert>Before</div></body>`);
  morph(`<!doctype html><body><div inert>After</div></body>`);

  assert.equal(doc.querySelector("div").textContent, "Before");
});

test("Morph: doesn’t update a focused input", () => {
  let doc = load(`<!doctype html><body><input value="server"></body>`);
  let input = doc.querySelector("input");
  input.focus();
  input.value = "typing";
  morph(`<!doctype html><body><input value="updated" class="new"></body>`);

  assert.equal(doc.querySelector("input"), input);
  assert.equal(input.value, "typing");
  assert.equal(input.hasAttribute("class"), false);
  assert.equal(doc.activeElement, input);
});

test("Morph: moves elements with an `id` instead of recreating them", () => {
  let doc = load(`<!doctype html><body><div><input id="first"></div><div><input id="second"></div></body>`);
  let first = doc.getElementById("first");
  morph(`<!doctype html><body><div><input id="second"></div><div><input id="first"></div></body>`);

  assert.equal(doc.getElementById("first"), first);
  assert.equal(doc.querySelectorAll("input")[1], first);
  // Idiomorph’s temporary holding element is cleaned up
  assert.equal(doc.querySelectorAll("div[hidden]").length, 0);
});

test("Morph: reports when a `<script>` changes", () => {
  load(`<!doctype html><body><script>let a = 1;</script></body>`);
  assert.deepEqual(morph(`<!doctype html><body><script>let a = 2;</script></body>`), ["modified"]);
});

test("Morph: doesn’t report an unchanged `<script>`", () => {
  load(`<!doctype html><body><script>let a = 1;</script><p>Before</p></body>`);
  assert.deepEqual(morph(`<!doctype html><body><script>let a = 1;</script><p>After</p></body>`), []);
});

test("Morph: reports when a `<script>` is added, including inside a new element", () => {
  load(`<!doctype html><body></body>`);
  assert.deepEqual(morph(`<!doctype html><body><script>let a = 1;</script></body>`), ["added"]);

  load(`<!doctype html><body></body>`);
  assert.deepEqual(morph(`<!doctype html><body><div><script>let a = 1;</script></div></body>`), ["added"]);
});

test("Morph: updates an existing declarative shadow root in place (#90)", () => {
  let doc = load(`<!doctype html><body><my-el><span>Before</span></my-el></body>`);
  let host = doc.querySelector("my-el");
  host.attachShadow({ mode: "open" }).innerHTML = `<p>Before</p>`;
  let shadowChild = host.shadowRoot.querySelector("p");

  morph(`<!doctype html><body><my-el><template shadowrootmode="open"><p>After</p></template><span>After</span></my-el></body>`);

  assert.equal(doc.querySelector("my-el"), host);
  assert.equal(host.shadowRoot.innerHTML, `<p>After</p>`);
  assert.equal(host.shadowRoot.querySelector("p"), shadowChild);
  assert.equal(host.querySelector("template"), null);
  assert.equal(host.textContent, "After");
});

test("Morph: attaches declarative shadow roots for new elements, including nested ones", () => {
  let doc = load(`<!doctype html><body></body>`);
  morph(`<!doctype html><body><div><outer-el><template shadowrootmode="open"><b>Outer</b><inner-el><template shadowrootmode="open"><i>Inner</i></template></inner-el></template></outer-el></div></body>`);

  let outer = doc.querySelector("outer-el");
  assert.equal(outer.querySelector("template"), null);
  assert.equal(outer.shadowRoot.querySelector("b").textContent, "Outer");
  assert.equal(outer.shadowRoot.querySelector("inner-el").shadowRoot.innerHTML, `<i>Inner</i>`);
});

// Loads `html` as served, lets `script` change it like a page script would, then applies `next`.
function update(html, script, next) {
  let doc = load(html);
  script(doc);
  let changes = morph(next, html);
  return { doc, changes };
}

test("Three-way: keeps `<html>` attributes set by page scripts and applies source changes", () => {
  let { doc } = update(
    `<!doctype html><html lang="en"><body></body></html>`,
    (doc) => doc.documentElement.setAttribute("data-theme", "dark"),
    `<!doctype html><html lang="fr"><body></body></html>`,
  );

  assert.equal(doc.documentElement.getAttribute("data-theme"), "dark");
  assert.equal(doc.documentElement.getAttribute("lang"), "fr");
});

test("Three-way: without the served HTML, page script changes are reset", () => {
  let doc = load(`<!doctype html><html lang="en"><body></body></html>`);
  doc.documentElement.setAttribute("data-theme", "dark");
  morph(`<!doctype html><html lang="fr"><body></body></html>`);

  assert.equal(doc.documentElement.hasAttribute("data-theme"), false);
});

test("Three-way: keeps an attribute a page script changed unless the source changed it too", () => {
  let html = (media) => `<!doctype html><head><link rel="stylesheet" href="/defer.css" media="${media}"></head><body></body>`;
  let loaded = (doc) => doc.querySelector("link").setAttribute("media", "all");

  let { doc } = update(html("print"), loaded, `${html("print")}<p>Changed</p>`);
  assert.equal(doc.querySelector("link").getAttribute("media"), "all");

  ({ doc } = update(html("print"), loaded, html("screen")));
  assert.equal(doc.querySelector("link").getAttribute("media"), "screen");
});

test("Three-way: keeps nodes added by page scripts and removes nodes removed from the source", () => {
  let { doc } = update(
    `<!doctype html><body><nav><span class="source">Source</span><p>Removed</p></nav></body>`,
    (doc) => {
      let status = doc.createElement("span");
      status.className = "status";
      doc.querySelector("nav").append(status);
    },
    `<!doctype html><body><nav><span class="source">Source</span></nav></body>`,
  );

  assert.equal(doc.querySelector(".status")?.parentNode, doc.querySelector("nav"));
  assert.equal(doc.querySelector(".source")?.textContent, "Source");
  assert.equal(doc.querySelector("p"), null);
});

test("Three-way: doesn’t re-add nodes a page script removed", () => {
  let { doc } = update(
    `<!doctype html><body><div class="banner">Dismiss me</div><p>Before</p></body>`,
    (doc) => doc.querySelector(".banner").remove(),
    `<!doctype html><body><div class="banner">Dismiss me</div><p>After</p></body>`,
  );

  assert.equal(doc.querySelector(".banner"), null);
  assert.equal(doc.querySelector("p").textContent, "After");
});

test("Three-way: keeps text a page script changed unless the source changed it too", () => {
  let html = (time, label) => `<!doctype html><body><time>${time}</time><p>${label}</p></body>`;
  let { doc } = update(
    html("2026-10-29", "Before"),
    (doc) => doc.querySelector("time").textContent = "2 days ago",
    html("2026-10-29", "After"),
  );

  assert.equal(doc.querySelector("time").textContent, "2 days ago");
  assert.equal(doc.querySelector("p").textContent, "After");

  ({ doc } = update(
    html("2026-10-29", "Before"),
    (doc) => doc.querySelector("time").textContent = "2 days ago",
    html("2026-10-30", "Before"),
  ));
  assert.equal(doc.querySelector("time").textContent, "2026-10-30");
});

test("Three-way: keeps form state a user changed", () => {
  let { doc } = update(
    `<!doctype html><body><input type="checkbox"><p>Before</p></body>`,
    (doc) => doc.querySelector("input").checked = true,
    `<!doctype html><body><input type="checkbox"><p>After</p></body>`,
  );

  assert.ok(doc.querySelector("input").checked);
  assert.equal(doc.querySelector("p").textContent, "After");
});

// Behaves like a Web Awesome (Lit) component: renders its own shadow root and reflects properties to attributes.
function defineComponent(window) {
  window.customElements.define("wa-like", class extends window.HTMLElement {
    static observedAttributes = ["variant"];
    constructor() {
      super();
      this.attachShadow({ mode: "open", delegatesFocus: true }).innerHTML = `<button part="base"><slot></slot></button>`;
    }
    connectedCallback() {
      if(!this.hasAttribute("variant")) {
        this.setAttribute("variant", "neutral");
      }
    }
    attributeChangedCallback(name, oldValue, value) {
      this.shadowRoot.querySelector("button").className = value;
    }
  });
}

test("Three-way: works with script-rendered components like Web Awesome", () => {
  let html = (variant, label) => `<!doctype html><body><wa-like${variant ? ` variant="${variant}"` : ""}>${label}</wa-like><wa-like id="other">Other</wa-like></body>`;
  let host, button;
  let { doc } = update(html("", "Before"), (doc) => {
    defineComponent(doc.defaultView);
    host = doc.querySelector("wa-like");
    button = host.shadowRoot.querySelector("button");
    host.setAttribute("open", ""); // Reflected from user interaction
  }, html("", "After"));

  assert.equal(doc.querySelector("wa-like"), host);
  assert.equal(host.shadowRoot.querySelector("button"), button, "Shadow root rendered by the component is left alone");
  assert.equal(host.getAttribute("variant"), "neutral");
  assert.ok(host.hasAttribute("open"));
  assert.equal(host.textContent, "After");

  ({ doc } = update(html("", "Before"), (doc) => {
    defineComponent(doc.defaultView);
    host = doc.querySelector("wa-like");
  }, `${html("brand", "Before")}<wa-like class="added">Added</wa-like>`));

  assert.equal(host.getAttribute("variant"), "brand");
  assert.equal(host.shadowRoot.querySelector("button").className, "brand");
  let added = doc.querySelector(".added");
  assert.equal(added.getAttribute("variant"), "neutral", "New components upgrade");
  assert.ok(added.shadowRoot?.querySelector("slot"));
});

// A script inserts its own `<style>` before the site’s, like the Font Awesome kit.
const KIT = ".fa{height:1em}";
function insertKit(doc, attribute) {
  let style = doc.createElement("style");
  style.textContent = KIT;
  if(attribute) {
    style.setAttribute(attribute, "");
  }
  doc.head.prepend(style);
  return style;
}
const page = (head, body = "") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
const getStyles = (doc) => [...doc.querySelectorAll("style")].map(style => style.textContent);
const hasTemporaryIds = (doc) => doc.querySelector("[id]") !== null;

test("Script-added: site CSS edits keep a `<style>` inserted before it, for more than one update", () => {
  let { doc } = update(page("<style>a{}</style>"), (doc) => insertKit(doc), page("<style>b{}</style>"));
  let kit = doc.querySelector("style");
  assert.deepEqual(getStyles(doc), [KIT, "b{}"]);
  assert.equal(hasTemporaryIds(doc), false);

  morph(page("<style>c{}</style>"), page("<style>b{}</style>"));
  assert.deepEqual(getStyles(doc), [KIT, "c{}"]);
  assert.equal(doc.querySelector("style"), kit);
  assert.equal(hasTemporaryIds(doc), false);
});

test("Script-added: removing the site `<style>` keeps one inserted before it", () => {
  let { doc } = update(page("<style>a{}</style>"), (doc) => insertKit(doc), page(""));
  assert.deepEqual(getStyles(doc), [KIT]);
});

test("Script-added: an identical `<style>` is counted as a duplicate", () => {
  let { doc } = update(page("<style>a{}</style>"), (doc) => insertKit(doc).textContent = "a{}", page("<style>b{}</style>"));
  assert.deepEqual(getStyles(doc).sort(), ["a{}", "b{}"]);
});

test("Script-added: temporary ids are removed when the morph throws", () => {
  let html = page("<style>a{}</style>");
  let doc = load(html);
  insertKit(doc);
  let seen;
  assert.throws(() => morph(page("<style>b{}</style><script>1</script>"), html, {
    onScriptChange() {
      seen = hasTemporaryIds(doc);
      throw new Error("Stop");
    },
  }), /Stop/);
  assert.equal(seen, true);
  assert.equal(hasTemporaryIds(doc), false);
});

test("Script-added: a preserved `<style>` doesn’t block a site CSS edit, with and without the served HTML", () => {
  let html = page("<style>a{}</style>");
  for(let previousHtml of [html, undefined]) {
    let doc = load(html);
    insertKit(doc, "data-buildawesome-preserve");
    morph(page("<style>b{}</style>"), previousHtml);
    assert.deepEqual(getStyles(doc), [KIT, "b{}"], `previousHtml: ${Boolean(previousHtml)}`);
    assert.equal(hasTemporaryIds(doc), false);
  }
});

test("Preserve: a preserved element the source removed stays without blocking its siblings", () => {
  let html = page("<style data-buildawesome-preserve>x{}</style><style>a{}</style>");
  for(let previousHtml of [html, undefined]) {
    let doc = load(html);
    morph(page("<style>b{}</style>"), previousHtml);
    assert.deepEqual(getStyles(doc), ["x{}", "b{}"], `previousHtml: ${Boolean(previousHtml)}`);
  }
});

test("Preserve: an element in the source isn’t duplicated after a script fills it", () => {
  let html = (text) => page("", `<div data-buildawesome-preserve></div><p>${text}</p>`);
  for(let previousHtml of [html("a"), undefined]) {
    let doc = load(html("a"));
    doc.querySelector("div").innerHTML = "<b>Client</b>";
    morph(html("b"), previousHtml);
    assert.equal(doc.body.innerHTML, `<div data-buildawesome-preserve=""><b>Client</b></div><p>b</p>`);
  }
});

test("`isPreserved`: matches are neither updated nor removed", () => {
  let isPreserved = (node) => node.nodeName === "ASIDE" || node.className === "widget";
  let html = page("", `<aside>Server</aside><div class="widget">Server</div><p>a</p>`);
  for(let previousHtml of [html, undefined]) {
    let doc = load(html);
    doc.querySelector("aside").textContent = "Client";
    morph(page("", `<aside>Edited</aside><p>b</p>`), previousHtml, { isPreserved });
    assert.equal(doc.body.innerHTML, `<aside>Client</aside><div class="widget">Server</div><p>b</p>`);
  }
});

test("`isPreserved`: an inserted `<style>` doesn’t block a site CSS edit", () => {
  let html = page("<style>a{}</style>");
  for(let previousHtml of [html, undefined]) {
    let doc = load(html);
    let kit = insertKit(doc);
    morph(page("<style>b{}</style>"), previousHtml, { isPreserved: (node) => node === kit });
    assert.deepEqual(getStyles(doc), [KIT, "b{}"]);
  }
});

test("Script-modified: a source element isn’t mistaken for a script-added one", () => {
  let head = (media, css) => page(`<link rel="stylesheet" href="/site.css" media="${media}"><style>${css}</style>`);
  let { doc } = update(head("print", "a{}"), (doc) => {
    doc.querySelector("link").setAttribute("media", "all");
    doc.querySelector("style").setAttribute("data-seen", "");
    insertKit(doc);
    doc.head.insertAdjacentHTML("afterbegin", `<link rel="stylesheet" href="/kit.css">`);
  }, head("screen", "b{}"));

  assert.deepEqual([...doc.querySelectorAll("link")].map(link => link.outerHTML), [
    `<link rel="stylesheet" href="/kit.css">`,
    `<link rel="stylesheet" href="/site.css" media="screen">`,
  ]);
  assert.deepEqual(getStyles(doc), [KIT, "b{}"]);
  assert.ok(doc.querySelectorAll("style")[1].hasAttribute("data-seen"));
});

test("Script-modified: a cache-busted stylesheet is still the source’s", () => {
  let { doc } = update(page(`<link rel="stylesheet" href="/site.css">`), (doc) => {
    doc.querySelector("link").href = "http://localhost/site.css?_bust=1";
    doc.head.insertAdjacentHTML("afterbegin", `<link rel="stylesheet" href="/kit.css">`);
  }, page(`<link rel="stylesheet" href="/new.css">`));

  assert.deepEqual([...doc.querySelectorAll("link")].map(link => link.getAttribute("href")), ["/kit.css", "/new.css"]);
});

test("Script-added: body edits keep elements inserted before or after the source’s", () => {
  let insert = (position) => (doc) => doc.body.insertAdjacentHTML(position, `<div class="toast">Saved</div>`);

  let { doc } = update(page("", "<div>a</div>"), insert("afterbegin"), page("", "<div>b</div>"));
  assert.equal(doc.body.innerHTML, `<div class="toast">Saved</div><div>b</div>`);

  ({ doc } = update(page("", "<div>a</div>"), insert("beforeend"), page("", "<div>a</div><div>b</div>")));
  assert.deepEqual([...doc.body.children].map(node => node.textContent).sort(), ["Saved", "a", "b"]);
});

test("Script-added: nested body edits keep inserted elements", () => {
  let html = (text) => page("", `<main class="page"><section>One</section><section>${text}</section></main>`);
  let { doc } = update(html("a"), (doc) => {
    doc.querySelector("main").setAttribute("data-ready", "");
    doc.querySelector("main").insertAdjacentHTML("afterbegin", `<section class="toc">Contents</section>`);
  }, html("b"));

  assert.deepEqual([...doc.querySelectorAll("section")].map(node => node.textContent), ["Contents", "One", "b"]);
});

const focusPage = (heading, attributes = "") => `<!doctype html><html><body><main>${heading.replace(">", `${attributes}>`)}<div class="body"><h2 id="x">X</h2><p>text</p></div><ul><li>after</li></ul></main></body></html>`;

test("Focus: an id change on the focused element keeps its later siblings, with and without the served HTML", async () => {
  for(let withPrevious of [true, false]) {
    let doc = load(focusPage(`<h1 id="a">A</h1>`, ` tabindex="0"`));
    let h1 = doc.querySelector("h1");
    h1.focus();
    let isComplete = await morphPage({ html: focusPage(`<h1 id="b">B</h1>`), previousHtml: withPrevious ? focusPage(`<h1 id="a">A</h1>`) : undefined });

    let main = doc.querySelector("main");
    assert.equal(isComplete, true);
    assert.equal(main.querySelector(".body p")?.textContent, "text", `withPrevious: ${withPrevious}`);
    assert.equal(main.querySelector(".body h2#x")?.textContent, "X");
    assert.equal(main.querySelector("ul li")?.textContent, "after");
    assert.deepEqual([...main.children].map(child => child.localName), ["h1", "div", "ul"]);
    assert.equal(main.querySelector("h1"), h1);
    assert.equal(h1.textContent, "B");
    assert.equal(h1.id, "b");
    assert.equal(doc.activeElement, h1);
  }
});

test("Focus: refocuses a replacement found by its order among same-tag elements", async () => {
  let doc = load(`<!doctype html><body><div><button>One</button></div></body>`);
  doc.querySelector("button").focus();
  await morphPage({ html: `<!doctype html><body><section><button>One</button></section></body>` });

  assert.equal(doc.activeElement, doc.querySelector("section button"));
});

test("Focus: skips a replacement with a different tag", async () => {
  let doc = load(`<!doctype html><body><div><button>One</button></div></body>`);
  doc.querySelector("button").focus();
  await morphPage({ html: `<!doctype html><body><div><a href="/">One</a></div></body>` });

  assert.equal(doc.activeElement, doc.body);
});

test("Focus: leaves focus a page script moved during the update", async () => {
  let doc = load(`<!doctype html><body><button>One</button></body>`);
  doc.defaultView.customElements.define("focus-grabber", class extends doc.defaultView.HTMLElement {
    connectedCallback() {
      this.tabIndex = 0;
      this.focus();
    }
  });
  doc.querySelector("button").focus();
  await morphPage({ html: `<!doctype html><body><button>One</button><focus-grabber></focus-grabber></body>` });

  assert.equal(doc.activeElement, doc.querySelector("focus-grabber"));
});

test("Focus: restores the caret in a replaced text input", async () => {
  let doc = load(`<!doctype html><body><div><input value="Hello world"></div></body>`);
  let input = doc.querySelector("input");
  input.focus();
  input.setSelectionRange(2, 5, "backward");
  await morphPage({ html: `<!doctype html><body><section><input value="Hello world"></section></body>` });

  let replacement = doc.querySelector("section input");
  assert.equal(doc.activeElement, replacement);
  assert.deepEqual([replacement.selectionStart, replacement.selectionEnd, replacement.selectionDirection], [2, 5, "backward"]);
});

test("Focus: restores the caret in a `contenteditable` element", async () => {
  let doc = load(`<!doctype html><body><div contenteditable="true">Hello world</div><p>Before</p></body>`);
  let editable = doc.querySelector("div");
  editable.focus();
  doc.getSelection().setBaseAndExtent(editable.firstChild, 2, editable.firstChild, 5);
  await morphPage({ html: `<!doctype html><body><div contenteditable="true">Hello world</div><p>After</p></body>` });

  let range = doc.getSelection().getRangeAt(0);
  assert.equal(doc.activeElement, editable);
  assert.deepEqual([range.startContainer, range.startOffset, range.endOffset], [editable.firstChild, 2, 5]);
});

test("Focus: waits for a replaced custom element to render", async () => {
  let doc = load(`<!doctype html><body><div><x-switch tabindex="0"></x-switch></div></body>`);
  let { HTMLElement } = doc.defaultView;
  doc.defaultView.customElements.define("x-switch", class extends HTMLElement {
    rendered = false;
    updateComplete = Promise.resolve().then(() => { this.rendered = true; });
    // Like Web Awesome, `focus()` throws until the first render
    focus(options) {
      if(!this.rendered) {
        throw new TypeError("Not rendered");
      }
      super.focus(options);
    }
  });
  doc.querySelector("x-switch").rendered = true;
  doc.querySelector("x-switch").focus();
  await morphPage({ html: `<!doctype html><body><section><x-switch tabindex="0"></x-switch></section></body>` });

  assert.equal(doc.activeElement, doc.querySelector("section x-switch"));
});

test("Events: `dispatchBeforeReload` waits for every `waitUntil` promise, including rejected ones", async () => {
  load(`<!doctype html><body></body>`);
  let settled = [];
  let details = [];
  document.addEventListener("buildawesome:beforereload", (e) => {
    details.push(Object.keys(e.detail));
    e.detail.waitUntil(new Promise(resolve => setTimeout(() => resolve(settled.push("slow")), 20)));
    e.detail.waitUntil(Promise.reject(new Error("Failed")));
    e.detail.waitUntil(Promise.resolve().then(() => settled.push("fast")));
  });
  await dispatchBeforeReload({ buildId: "b1" });

  assert.deepEqual(details, [["buildId", "waitUntil"]]);
  assert.deepEqual(settled.sort(), ["fast", "slow"]);
});

test("Events: `dispatchBeforeReload` stops waiting after the timeout", async () => {
  load(`<!doctype html><body></body>`);
  document.addEventListener("buildawesome:beforereload", (e) => e.detail.waitUntil(new Promise(() => {})));
  let start = Date.now();
  await dispatchBeforeReload({ buildId: "b1", timeout: 30 });

  assert.ok(Date.now() - start < 1000);
});

test("Events: `dispatchBeforeReload` doesn’t wait without listeners", async () => {
  load(`<!doctype html><body></body>`);
  let isDone = false;
  let done = dispatchBeforeReload({ buildId: "b1", timeout: 10000 }).then(() => isDone = true);
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(isDone, true);
  await done;
});

test("Events: `dispatchReload` sends `buildId` and `changed`", () => {
  load(`<!doctype html><body></body>`);
  let details = [];
  document.addEventListener("buildawesome:reload", (e) => details.push(e.detail));
  dispatchReload({ buildId: "b1", changed: false });

  assert.deepEqual(details, [{ buildId: "b1", changed: false }]);
});

test("Events: `dispatchBeforeFullReload` returns `false` when a page script blocks the reload", () => {
  load(`<!doctype html><body></body>`);
  assert.equal(dispatchBeforeFullReload({ via: "css" }), true);

  let details = [];
  document.addEventListener("buildawesome:beforefullreload", (e) => {
    details.push(e.detail);
    e.preventDefault();
  });
  assert.equal(dispatchBeforeFullReload({ via: "css" }), false);
  assert.deepEqual(details, [{ via: "css" }]);
});

test("Morph: reports content Idiomorph drops so the caller can reload", async () => {
  load(`<!doctype html><body><div inert></div><section><p id="note">Body</p></section></body>`);
  assert.equal(await morphPage({ html: `<!doctype html><body><div inert><p id="note">Body</p></div></body>` }), false);
  assert.equal(document.querySelector("[hidden]"), null);

  load(`<!doctype html><body><section><p id="note">Body</p></section></body>`);
  assert.equal(await morphPage({ html: `<!doctype html><body><div><p id="note">Body</p></div></body>` }), true);
});
