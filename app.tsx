// bb-plugin-ripwire — BB plugin frontend entry.
// Compiled by `bb plugin build` into dist/app.js + dist/app.css.
import { definePluginApp } from "@get-bb/plugin-sdk/app";
import { RipwirePage } from "@/components/ripwire-page";

export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "ripwire",
    title: "Ripwire",
    icon: "Workflow",
    path: "board",
    component: RipwirePage,
  });
});
