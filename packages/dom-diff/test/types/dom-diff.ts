import { Idiomorph } from "idiomorph";
import { morphPage, dispatchBeforeReload, dispatchReload, dispatchBeforeFullReload } from "@11ty/dom-diff";
import { morphPage as morphPageBundled, dispatchBeforeReload as dispatchBeforeReloadBundled } from "@11ty/dom-diff/with-idiomorph";

let options = {
  html: "<!doctype html>",
  previousHtml: "<!doctype html>",
  isPreserved: (node: Node) => node.nodeName === "ASIDE",
  onScriptChange: (change: "added" | "modified") => console.log(change),
  cacheBustParam: "_bust",
};

let isComplete: Promise<boolean> = morphPage({ Idiomorph, ...options });
morphPage({ Idiomorph, html: "" });
morphPageBundled(options);
morphPageBundled({ html: "" });

// @ts-expect-error missing `Idiomorph`
morphPage({ html: "" });
// @ts-expect-error missing `html`
morphPageBundled({});

let waited: Promise<void> = dispatchBeforeReload({ buildId: "b1", timeout: 500 });
dispatchBeforeReload();
dispatchBeforeReloadBundled({});
dispatchReload({ buildId: "b1", changed: true });
// @ts-expect-error missing `changed`
dispatchReload({ buildId: "b1" });
let isAllowed: boolean = dispatchBeforeFullReload({ via: "css" });
dispatchBeforeFullReload();
