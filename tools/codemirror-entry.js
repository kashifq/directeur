// Bundled once into sim/vendor/codemirror.js (npm run vendor) so the site needs no build step.
export { EditorView, basicSetup } from "codemirror";
export { EditorState } from "@codemirror/state";
export { keymap, hoverTooltip } from "@codemirror/view";
export { indentWithTab } from "@codemirror/commands";
export { yaml } from "@codemirror/lang-yaml";
export { linter, lintGutter } from "@codemirror/lint";
export { autocompletion } from "@codemirror/autocomplete";
