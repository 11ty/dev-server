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
function findUnpaired(sourceParent, parent, { cacheBustParam, canPair = (source, element) => true }, unpaired = new Set()) {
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
      findUnpaired(source, best, { cacheBustParam, canPair }, unpaired);
    }
  }

  for(let element of remaining) {
    unpaired.add(element);
  }
  return unpaired;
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
 * @returns {void}
 */
export function morphPage({ Idiomorph, html, previousHtml, isPreserved, onScriptChange, cacheBustParam }) {
  let parse = (content) => new DOMParser().parseFromString(content, "text/html").documentElement;
  let isNodePreserved = (node) => Boolean(node.hasAttribute?.(PRESERVE_ATTR) || isPreserved?.(node));

  // Morphing from a parsed `<html>` (not a string) keeps its attributes in sync and allows an omitted `</html>`
  let newRoot = parse(html);
  let liveRoot = document.documentElement;
  let canPair = (source, element) => isNodePreserved(source) === isNodePreserved(element);
  let separate = [...findUnpaired(newRoot, liveRoot, { cacheBustParam, canPair })].filter(isNodePreserved);

  let changes;
  let scriptAdded = new Set();
  if(typeof previousHtml === "string") {
    let previousRoot = parse(previousHtml);
    scriptAdded = findUnpaired(previousRoot, liveRoot, { cacheBustParam });
    changes = getSourceChanges(Idiomorph, previousRoot, newRoot);
  }

  let options = getMorphOptions({ Idiomorph, changes, scriptAdded, isPreserved: isNodePreserved, onScriptChange, cacheBustParam });
  let temporaryIds = [...new Set([...separate, ...scriptAdded])].filter(element => !element.hasAttribute("id"));
  try {
    // Idiomorph pairs elements without an `id` by position, so these would be overwritten by a sibling’s update
    temporaryIds.forEach((element, index) => element.setAttribute("id", `dom-diff-temporary-${index}`));
    Idiomorph.morph(liveRoot, newRoot, options);
  } finally {
    for(let element of temporaryIds) {
      element.removeAttribute("id");
    }
  }
}
