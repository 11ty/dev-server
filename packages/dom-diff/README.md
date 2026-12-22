# `@11ty/dom-diff`

Updates a live page in place to match new HTML with [Idiomorph](https://github.com/bigskysoftware/idiomorph), keeping what page scripts changed.

```js
import { morphPage } from "@11ty/dom-diff/with-idiomorph";

let isComplete = await morphPage({
  html, // the new page
  previousHtml, // optional: the page as last served, to keep what page scripts changed since
  isPreserved: (node) => false, // optional: leave a node alone, like `data-buildawesome-preserve`
  onScriptChange: (change) => {}, // optional: a `<script>` was "added" or "modified"
  cacheBustParam: "_bust", // optional: query param to keep on stylesheet URLs
});
```

The page is updated before `morphPage` returns. Its promise resolves once focus is restored (the caret too), to `false` when Idiomorph dropped content it couldn’t place; reload the page then.

## Events

Fire the same events as the Build Awesome dev server around an update:

```js
import { dispatchBeforeReload, dispatchReload, dispatchBeforeFullReload } from "@11ty/dom-diff/with-idiomorph";

// `buildawesome:beforereload` with `detail: { buildId, waitUntil(promise) }`, waiting for the promises (1000 ms at most)
await dispatchBeforeReload({ buildId, timeout: 1000 });

// `buildawesome:reload` with `detail: { buildId, changed }`
dispatchReload({ buildId, changed: true });

// `buildawesome:beforefullreload` with `detail: { via }`; `false` when a page script blocked it with `preventDefault()`
if(dispatchBeforeFullReload({ via: "dropped content" })) {
  location.reload();
}
```

Import from `@11ty/dom-diff` to pass in your own `Idiomorph`.
