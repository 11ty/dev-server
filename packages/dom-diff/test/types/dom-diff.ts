import { Idiomorph } from "idiomorph";
import { morphPage } from "@11ty/dom-diff";
import { morphPage as morphPageBundled } from "@11ty/dom-diff/with-idiomorph";

let options = {
  html: "<!doctype html>",
  previousHtml: "<!doctype html>",
  isPreserved: (node: Node) => node.nodeName === "ASIDE",
  onScriptChange: (change: "added" | "modified") => console.log(change),
  cacheBustParam: "_bust",
};

morphPage({ Idiomorph, ...options });
morphPage({ Idiomorph, html: "" });
morphPageBundled(options);
morphPageBundled({ html: "" });

// @ts-expect-error missing `Idiomorph`
morphPage({ html: "" });
// @ts-expect-error missing `html`
morphPageBundled({});
