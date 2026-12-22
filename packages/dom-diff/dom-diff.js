const PRESERVE_ATTR = "data-buildawesome-preserve";

// Declarative Shadow DOM https://github.com/11ty/eleventy-dev-server/issues/90
function isShadowRootTemplate(node) {
  return node?.nodeName === "TEMPLATE" && node.hasAttribute("shadowrootmode");
}

// `DOMParser` leaves `<template shadowrootmode>` inert, so morph (or attach) the shadow root it declares.
function morphShadowRoot(host, template, Idiomorph, options) {
  let root = host.shadowRoot;
  if(!root) {
    try {
      root = host.attachShadow({ mode: template.getAttribute("shadowrootmode") });
    } catch(e) {
      // Closed shadow roots can’t be reached
      return;
    }
  }
  Idiomorph.morph(root, template.content, { ...options, morphStyle: "innerHTML" });
}

// Pairs the previously served HTML with the new HTML using a throwaway morph, recording what the source looked like before.
function getSourceChanges(Idiomorph, previousRoot, newRoot) {
  let walker = previousRoot.ownerDocument.createTreeWalker(previousRoot, NodeFilter.SHOW_ALL);
  let original = new WeakSet();
  for(let node = /** @type {Node | null} */ (walker.currentNode); node; node = walker.nextNode()) {
    original.add(node);
  }

  let before = new Map(); // new node → its previous attributes (or text)
  let removed = new Map(); // new parent → counts of child node names the source removed
  let previousToNew = new Map();
  Idiomorph.morph(previousRoot, newRoot, {
    head: { style: /** @type {const} */ ("morph") },
    restoreFocus: false,
    callbacks: {
      beforeNodeMorphed: (oldNode, newNode) => {
        // Skip the empty elements Idiomorph creates to hold new content
        if(original.has(oldNode)) {
          previousToNew.set(oldNode, newNode);
          before.set(newNode, oldNode.nodeType === Node.ELEMENT_NODE ? new Map([...oldNode.attributes].map(({ name, value }) => [name, value])) : oldNode.nodeValue);
        }
        return true;
      },
      beforeNodeRemoved: (oldNode) => {
        let parent = previousToNew.get(oldNode.parentNode);
        if(parent && original.has(oldNode)) {
          let counts = removed.get(parent) || new Map();
          counts.set(oldNode.nodeName, (counts.get(oldNode.nodeName) || 0) + 1);
          removed.set(parent, counts);
        }
        return true;
      },
    },
  });

  return { before, removed };
}

function isLinkNodeMatch(from, to, cacheBustParam) {
  // Issue #18 https://github.com/11ty/eleventy-dev-server/issues/18
  // Don’t update a <link> if the cache-busting param is the only thing that’s different
  if(!cacheBustParam || from.tagName !== "LINK" || to.tagName !== "LINK") {
    return false;
  }

  let fromClone = from.cloneNode();
  let toClone = to.cloneNode();

  fromClone.removeAttribute("href");
  toClone.removeAttribute("href");

  // Speed-up trick from morphdom docs
  // https://dom.spec.whatwg.org/#concept-node-equals

  // if all other attributes besides href match
  if(!fromClone.isEqualNode(toClone)) {
    return false;
  }

  let oldHref = from.getAttribute("href");
  let newHref = to.getAttribute("href");
  if(oldHref === null || newHref === null) {
    return false;
  }

  // Resolved against this page, since the parsed document may not share its base URL
  let oldUrl = URL.parse(oldHref, document.baseURI);
  let newUrl = URL.parse(newHref, document.baseURI);
  if(!oldUrl || !newUrl) {
    return false;
  }

  // The morph would otherwise force href="style.css?_bust" => href="style.css"
  let isErasing = oldUrl.searchParams.has(cacheBustParam) && !newUrl.searchParams.has(cacheBustParam);
  if(!isErasing) {
    // not a match if the param has a new value (not being erased)
    return false;
  }

  oldUrl.searchParams.set(cacheBustParam, "");
  newUrl.searchParams.set(cacheBustParam, "");

  // is a match if erasing and the rest of the href matches too
  return oldUrl.toString() === newUrl.toString();
}

// Ignores the cache-busting param (and how the URL is written), so a refreshed stylesheet still equals its source.
function getKey(element, cacheBustParam) {
  let url = element.tagName === "LINK" && URL.parse(element.getAttribute("href") ?? "", document.baseURI);
  if(!url) {
    return element.outerHTML;
  }
  if(cacheBustParam) {
    url.searchParams.delete(cacheBustParam);
  }
  let clone = element.cloneNode();
  clone.setAttribute("href", url.toString());
  return clone.outerHTML;
}

function getSimilarity(a, b) {
  let score = [...a.attributes].filter(({ name, value }) => b.getAttribute(name) === value).length;
  let [textA, textB] = [a.textContent, b.textContent];
  if(textA === textB) {
    return score + 2;
  }
  return textA && textB && (textA.includes(textB) || textB.includes(textA)) ? score + 1 : score;
}

// Finds the outermost elements in `parent` without a counterpart in `sourceParent`: equal elements pair up first, then the most similar ones, since a page script may have modified them.
/**
 * @param {Element} sourceParent
 * @param {Element} parent
 * @param {{ cacheBustParam?: string, canPair?: (source: Element, element: Element) => boolean, pairs?: Map<Element, Element> }} options
 * @param {Set<Element>} [unpaired]
 * @returns {Set<Element>}
 */
function findUnpaired(sourceParent, parent, { cacheBustParam, canPair = (source, element) => true, pairs }, unpaired = new Set()) {
  let remaining = new Set(parent.children);
  let byKey = new Map();
  for(let element of remaining) {
    let key = getKey(element, cacheBustParam);
    byKey.set(key, byKey.get(key) || []);
    byKey.get(key).push(element);
  }

  let modified = [];
  for(let source of sourceParent.children) {
    let key = getKey(source, cacheBustParam);
    let equal = byKey.get(key)?.shift();
    if(equal) {
      remaining.delete(equal);
    } else {
      modified.push(source);
    }
  }

  for(let source of modified) {
    let best;
    let bestScore = -1;
    for(let element of remaining) {
      if(element.tagName === source.tagName && canPair(source, element)) {
        let score = getSimilarity(source, element);
        if(score > bestScore) {
          [best, bestScore] = [element, score];
        }
        // Nothing can be more similar, which keeps long lists fast
        if(score === source.attributes.length + 2) {
          break;
        }
      }
    }
    if(best) {
      remaining.delete(best);
      pairs?.set(best, source);
      findUnpaired(source, best, { cacheBustParam, canPair, pairs }, unpaired);
    }
  }

  for(let element of remaining) {
    unpaired.add(element);
  }
  return unpaired;
}

// Idiomorph won’t pair elements whose ids differ and stops looking past the focused element and its ancestors, so everything after them would be replaced or dropped.
function matchFocusIds(liveRoot, newRoot, pairs) {
  let renamed = new Map();
  for(let element = document.activeElement; element && element !== liveRoot; element = element.parentElement) {
    let id = element.getAttribute("id");
    let newId = pairs.get(element)?.getAttribute("id");
    if(!id || id === newId || newRoot.querySelector(`[id="${CSS.escape(id)}"]`)) {
      continue;
    }
    if(newId && document.getElementById(newId)) {
      continue;
    }
    renamed.set(element, id);
    if(newId) {
      element.setAttribute("id", newId);
    } else {
      element.removeAttribute("id");
    }
  }
  return renamed;
}

// Idiomorph deletes its pantry without callbacks, so this finds what it would drop that the new page (or a page script) still needs.
function hasLostContent(pantry, newRoot, keep) {
  let ids = new Set([...newRoot.querySelectorAll("[id]")].map(element => element.getAttribute("id")));
  return [...pantry.querySelectorAll("*")].some(element => ids.has(element.getAttribute("id")) || keep(element));
}

// Returns a `:nth-of-type` path from the nearest ancestor-or-self with an `id` (or from `<html>`).
function getFocusPath(element) {
  let steps = [];
  let node = element;
  while(node && node !== document.documentElement && !node.id) {
    let parent = node.parentElement;
    if(!parent) {
      return;
    }
    let index = [...parent.children].filter(child => child.tagName === node.tagName).indexOf(node) + 1;
    steps.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${index})`);
    node = parent;
  }
  if(!node) {
    return;
  }
  return { id: node.id || undefined, selector: steps.join(" > ") || undefined };
}

function findByFocusPath({ id, selector }) {
  let root = id ? document.getElementById(id) : document.documentElement;
  if(!root || !selector) {
    return root;
  }
  return root.querySelector(`:scope > ${selector}`);
}

function isTextControl(element) {
  return ["INPUT", "TEXTAREA"].includes(element?.tagName);
}

function isFocusLost() {
  return !document.activeElement || document.activeElement === document.body;
}

function focusElement(element) {
  try {
    element.focus({ preventScroll: true });
  } catch(e) {
    // Custom elements may throw before their first render (e.g. Web Awesome’s `focus()` uses a not-yet-rendered input)
  }
}

// Records what has focus so it can be restored after the morph replaces it.
function captureFocus() {
  let element = /** @type {any} */ (document.activeElement);
  if(!element || element === document.body) {
    return;
  }

  /** @type {Record<string, any>} */
  let state = {
    element,
    tagName: element.tagName,
    path: getFocusPath(element),
    // Survives the structural changes that make the morph replace an element
    tagIndex: [...document.getElementsByTagName(element.localName)].indexOf(element),
    // Inner shadow DOM nodes have no path; only the host is found again
    shadowElement: element.shadowRoot?.activeElement || undefined,
  };

  if(isTextControl(element) && typeof element.selectionStart === "number") {
    let { selectionStart, selectionEnd, selectionDirection } = element;
    state.selection = { selectionStart, selectionEnd, selectionDirection };
  } else if(element.isContentEditable) {
    let selection = document.getSelection();
    let range = selection?.rangeCount ? selection.getRangeAt(0) : undefined;
    if(range && element.contains(range.startContainer) && element.contains(range.endContainer)) {
      let { startContainer, startOffset, endContainer, endOffset } = range;
      state.range = { startContainer, startOffset, endContainer, endOffset };
    }
  }

  return state;
}

// Idiomorph matches nothing past an unmatched ancestor of the focused element, so later siblings kept in the source would be dropped; a focused text control stays, since the morph leaves it alone.
function releaseFocus() {
  let element = /** @type {HTMLElement | null} */ (document.activeElement);
  if(element && element !== document.body && !element.matches(":is(input,textarea,select)")) {
    element.blur();
  }
}

function restoreCaret(state, target) {
  if(state.selection && isTextControl(target)) {
    let { selectionStart, selectionEnd, selectionDirection } = state.selection;
    try {
      target.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
    } catch(e) {
      // Some input types don’t support selection
    }
  } else if(state.range && target === state.element) {
    let { startContainer, startOffset, endContainer, endOffset } = state.range;
    if(target.contains(startContainer) && target.contains(endContainer)) {
      let clamp = (node, offset) => Math.min(offset, node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length);
      document.getSelection()?.setBaseAndExtent(startContainer, clamp(startContainer, startOffset), endContainer, clamp(endContainer, endOffset));
    }
  }
}

// Refocuses the recorded element (or its same-tag replacement) unless something else has focus now.
async function restoreFocus(state) {
  if(!state || !isFocusLost()) {
    return;
  }

  let target = state.element;
  if(!target.isConnected) {
    target = state.path ? findByFocusPath(state.path) : undefined;
    if(target?.tagName !== state.tagName) {
      target = document.getElementsByTagName(state.element.localName)[state.tagIndex];
    }
    if(target?.tagName !== state.tagName) {
      return;
    }
  }

  let focusTarget = target === state.element && state.shadowElement?.isConnected ? state.shadowElement : target;
  focusElement(focusTarget);

  // A replaced custom element may need to render before it can take focus
  if(isFocusLost() && globalThis.customElements?.get(target.localName)) {
    await (target.updateComplete || new Promise(resolve => setTimeout(resolve)));
    if(!isFocusLost() || !target.isConnected) {
      return;
    }
    focusElement(focusTarget);
  }

  restoreCaret(state, target);
}

/**
 * Fires `buildawesome:beforereload` so page scripts can prepare for an update, and waits for the promises they pass to `waitUntil`.
 *
 * @param {object} [options]
 * @param {string} [options.buildId]
 * @param {number} [options.timeout] Most milliseconds to wait.
 * @returns {Promise<void>}
 */
export async function dispatchBeforeReload({ buildId, timeout = 1000 } = {}) {
  /** @type {unknown[]} */
  let promises = [];
  document.dispatchEvent(new CustomEvent("buildawesome:beforereload", {
    detail: {
      buildId,
      waitUntil: (promise) => promises.push(promise),
    },
  }));

  if(promises.length > 0) {
    let timer;
    await Promise.race([
      Promise.allSettled(promises),
      new Promise(resolve => timer = setTimeout(resolve, timeout)),
    ]);
    clearTimeout(timer);
  }
}

/**
 * Fires `buildawesome:reload` after a rebuild.
 *
 * @param {object} options
 * @param {string} [options.buildId]
 * @param {boolean} options.changed Whether the rebuild changed this page.
 * @returns {void}
 */
export function dispatchReload({ buildId, changed }) {
  document.dispatchEvent(new CustomEvent("buildawesome:reload", { detail: { buildId, changed } }));
}

/**
 * Fires the cancelable `buildawesome:beforefullreload`, so page scripts can block a full reload (e.g. for unsaved edits) with `preventDefault()`.
 *
 * @param {object} [options]
 * @param {string} [options.via] Why the page would reload.
 * @returns {boolean} Whether the reload may go ahead.
 */
export function dispatchBeforeFullReload({ via } = {}) {
  return document.dispatchEvent(new CustomEvent("buildawesome:beforefullreload", { cancelable: true, detail: { via } }));
}

// With `changes` (from `getSourceChanges`), only source changes are applied, keeping what page scripts changed.
function getMorphOptions({ Idiomorph, changes, scriptAdded, isPreserved, onScriptChange, cacheBustParam }) {
  let liveToNew = new WeakMap();
  let options = {
    // Match `<head>` children in place like `<body>`; the default merge appends new nodes, which reorders stylesheets
    head: { style: /** @type {const} */ ("morph") },
    callbacks: {
      beforeNodeAdded: (node) => {
        if(isShadowRootTemplate(node)) {
          return false;
        }
        // Was in the source before, so a page script removed it
        return !changes?.before.has(node);
      },
      afterNodeAdded: (node) => {
        if(node.nodeType !== Node.ELEMENT_NODE) {
          return;
        }

        if(node.nodeName === "SCRIPT" || node.querySelector("script")) {
          onScriptChange?.("added");
        }

        for(let template of node.querySelectorAll("template[shadowrootmode]")) {
          morphShadowRoot(template.parentElement, template, Idiomorph, options);
          template.remove();
        }
      },
      beforeNodeRemoved: (node) => {
        // Don’t discard stylesheets inserted via script! (e.g. Web Awesome)
        // TODO maybe more defensive?
        if((node?.tagName || "").toLowerCase() === "link") {
          return false;
        }

        if(scriptAdded.has(node) || isPreserved(node)) {
          return false;
        }

        let parent = liveToNew.get(node.parentNode);
        if(changes && changes.before.has(parent)) {
          // Only remove as many of these as the source did; the rest were added by page scripts
          let counts = changes.removed.get(parent);
          let count = counts?.get(node.nodeName) || 0;
          if(count === 0) {
            return false;
          }
          counts.set(node.nodeName, count - 1);
        }
        return true;
      },
      beforeAttributeUpdated: (name, element) => {
        let newElement = liveToNew.get(element);
        let attributes = changes?.before.get(newElement);
        if(attributes instanceof Map) {
          // Unchanged in the source, so keep what a page script set
          return (attributes.get(name) ?? null) !== newElement.getAttribute(name);
        }
        return true;
      },
      beforeNodeMorphed: (fromEl, toEl) => {
        liveToNew.set(fromEl, toEl);

        if(isPreserved(fromEl)) {
          return false;
        }

        if(fromEl.nodeType !== Node.ELEMENT_NODE) {
          let text = changes?.before.get(toEl);
          return typeof text !== "string" || text !== toEl.nodeValue;
        }

        if(fromEl.hasAttribute("inert")) {
          return false;
        }

        if(fromEl.matches(':is(input,textarea,select):focus')) {
          return false;
        }

        if(fromEl.nodeName === "SCRIPT" && toEl.nodeName === "SCRIPT") {
          if(toEl.innerHTML !== fromEl.innerHTML) {
            onScriptChange?.("modified");
          }

          return false;
        }

        if(isLinkNodeMatch(fromEl, toEl, cacheBustParam)) {
          return false;
        }

        let template = [...toEl.children].find(child => isShadowRootTemplate(child));
        if(template) {
          morphShadowRoot(fromEl, template, Idiomorph, options);
        }

        return true;
      },
    },
  };
  return options;
}

/**
 * Updates the current page in place to match new HTML.
 *
 * @param {object} options
 * @param {typeof import("idiomorph").Idiomorph} options.Idiomorph
 * @param {string} options.html The new page.
 * @param {string} [options.previousHtml] The page as last served, to keep what page scripts changed since.
 * @param {(node: Node) => boolean} [options.isPreserved] Whether to leave a node alone, in addition to `data-buildawesome-preserve` (also called with elements in `html`, to pair them up).
 * @param {(change: "added" | "modified") => void} [options.onScriptChange] Called for each `<script>` change, since scripts don’t run again.
 * @param {string} [options.cacheBustParam] Query param on live stylesheet URLs to keep when it’s the only difference.
 * @returns {Promise<boolean>} Resolves once focus is restored: `false` when Idiomorph dropped content it couldn’t place, so the caller should reload the page. The page itself is updated before this returns.
 */
export function morphPage({ Idiomorph, html, previousHtml, isPreserved, onScriptChange, cacheBustParam }) {
  let parse = (content) => new DOMParser().parseFromString(content, "text/html").documentElement;
  let isNodePreserved = (node) => Boolean(node.hasAttribute?.(PRESERVE_ATTR) || isPreserved?.(node));

  // Morphing from a parsed `<html>` (not a string) keeps its attributes in sync and allows an omitted `</html>`
  let newRoot = parse(html);
  let liveRoot = document.documentElement;
  let canPair = (source, element) => isNodePreserved(source) === isNodePreserved(element);
  let pairs = new Map();
  let separate = [...findUnpaired(newRoot, liveRoot, { cacheBustParam, canPair, pairs })].filter(isNodePreserved);

  let changes;
  let scriptAdded = new Set();
  if(typeof previousHtml === "string") {
    let previousRoot = parse(previousHtml);
    scriptAdded = findUnpaired(previousRoot, liveRoot, { cacheBustParam });
    changes = getSourceChanges(Idiomorph, previousRoot, newRoot);
  }

  let options = getMorphOptions({ Idiomorph, changes, scriptAdded, isPreserved: isNodePreserved, onScriptChange, cacheBustParam });
  let isLost = false;
  let rootChildren = new Set(liveRoot.children);
  options.callbacks.afterNodeMorphed = (node) => {
    // Runs before Idiomorph removes its pantry, the hidden `<div>` it appended to the root
    if(node === liveRoot) {
      let pantry = [...liveRoot.children].find(child => !rootChildren.has(child) && child.localName === "div" && child.hasAttribute("hidden"));
      isLost = Boolean(pantry && hasLostContent(pantry, newRoot, (element) => scriptAdded.has(element) || isNodePreserved(element)));
    }
  };

  let temporaryIds = [...new Set([...separate, ...scriptAdded])].filter(element => !element.hasAttribute("id"));
  let focusState = captureFocus();
  let renamed = matchFocusIds(liveRoot, newRoot, pairs);
  releaseFocus();
  let isMorphed = false;
  try {
    // Idiomorph pairs elements without an `id` by position, so these would be overwritten by a sibling’s update
    temporaryIds.forEach((element, index) => element.setAttribute("id", `dom-diff-temporary-${index}`));
    Idiomorph.morph(liveRoot, newRoot, options);
    isMorphed = true;
  } finally {
    for(let element of temporaryIds) {
      element.removeAttribute("id");
    }
    if(!isMorphed) {
      for(let [element, id] of renamed) {
        element.setAttribute("id", id);
      }
      restoreFocus(focusState);
    }
  }
  return restoreFocus(focusState).then(() => !isLost);
}
