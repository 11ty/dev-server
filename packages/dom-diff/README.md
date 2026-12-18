# `@11ty/dom-diff`

Updates a live page in place to match new HTML with [Idiomorph](https://github.com/bigskysoftware/idiomorph), keeping what page scripts changed.

```js
import { morphPage } from "@11ty/dom-diff/with-idiomorph";

morphPage({
  html, // the new page
  previousHtml, // optional: the page as last served, to keep what page scripts changed since
  isPreserved: (node) => false, // optional: leave a node alone, like `data-buildawesome-preserve`
  onScriptChange: (change) => {}, // optional: a `<script>` was "added" or "modified"
  cacheBustParam: "_bust", // optional: query param to keep on stylesheet URLs
});
```

Import from `@11ty/dom-diff` to pass in your own `Idiomorph`.
