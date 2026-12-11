// YAML editor for rider/plan files: CodeMirror + autocomplete and hover docs from our JSON Schema,
// and the compiler's own errors as inline diagnostics.
import { EditorView, basicSetup, keymap, hoverTooltip, indentWithTab, yaml, linter, lintGutter, autocompletion } from "./vendor/codemirror.js";

const KEY_LINE = /^(\s*)(-\s+)?([A-Za-z_][\w]*)\s*:/;

/** Schema node for a path of keys (follows object variants of oneOf and array items). */
function nodeAt(schema, path) {
  let node = schema;
  for (const seg of path) {
    if (!node) return null;
    if (node.oneOf) node = node.oneOf.find((v) => v.type === "object") || node;
    if (node.type === "array") node = node.items;
    node = node?.properties?.[seg] ?? null;
  }
  if (node?.oneOf) node = { ...node.oneOf.find((v) => v.type === "object"), description: node.description };
  if (node?.type === "array") node = { ...node.items, description: node.description };
  return node;
}

/** Path of parent keys for a line, from indentation (block-style YAML). */
function parentPath(doc, lineNo, indent) {
  const path = [];
  let want = indent;
  for (let n = lineNo - 1; n >= 1 && want > 0; n--) {
    const text = doc.line(n).text;
    if (!text.trim() || text.trim().startsWith("#")) continue;
    const m = KEY_LINE.exec(text);
    if (!m) continue;
    const ind = m[1].length + (m[2] ? m[2].length : 0);
    if (m[1].length < want) {
      // A "- key:" line: its key belongs to the list item, siblings sit at ind; the list key is further up.
      if (m[2] && ind === want) continue;
      path.unshift(m[3]);
      want = m[1].length;
    }
  }
  return path;
}

function completions(schema) {
  return (ctx) => {
    const line = ctx.state.doc.lineAt(ctx.pos);
    const before = line.text.slice(0, ctx.pos - line.from);
    // Value position: "key: <cursor>" with an enum.
    const v = /^(\s*)(-\s+)?([A-Za-z_]\w*)\s*:\s*(\w*)$/.exec(before);
    if (v) {
      const indent = v[1].length + (v[2] ? v[2].length : 0);
      const node = nodeAt(schema, [...parentPath(ctx.state.doc, line.number, indent), v[3]]);
      const opts = node?.enum ?? (node?.oneOf ? node.oneOf.filter((x) => "const" in x && typeof x.const === "string").map((x) => x.const) : null);
      if (!opts?.length) return null;
      return { from: ctx.pos - v[4].length, options: opts.map((o) => ({ label: String(o), type: "enum" })) };
    }
    // Key position.
    const k = /^(\s*)(-\s+)?(\w*)$/.exec(before);
    if (!k || (!ctx.explicit && !k[3] && !k[2])) return null;
    const indent = k[1].length + (k[2] ? k[2].length : 0);
    const node = nodeAt(schema, parentPath(ctx.state.doc, line.number, indent));
    if (!node?.properties) return null;
    return {
      from: ctx.pos - k[3].length,
      options: Object.entries(node.properties).map(([key, p]) => ({
        label: key, type: "property", info: p.description || undefined,
        apply: p.type === "object" || p.oneOf || p.type === "array" ? `${key}:\n${" ".repeat(indent + 2)}` : `${key}: `,
      })),
    };
  };
}

function hover(schema) {
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    const m = KEY_LINE.exec(line.text);
    if (!m) return null;
    const start = line.from + line.text.indexOf(m[3], m[1].length), end = start + m[3].length;
    if (pos < start || pos > end) return null;
    const indent = m[1].length + (m[2] ? m[2].length : 0);
    const node = nodeAt(schema, [...parentPath(view.state.doc, line.number, indent), m[3]]);
    if (!node?.description) return null;
    return { pos: start, end, above: true, create: () => { const d = document.createElement("div"); d.className = "cm-doc"; d.textContent = node.description; return { dom: d }; } };
  });
}

/** Map a compiler error ("rules.fueling.every_kJ: unknown ...", "YAML: ... (line 3)") to a document range. */
function locate(doc, err) {
  const ln = /\(line (\d+)\)/.exec(err);
  if (ln) { const l = doc.line(Math.min(doc.lines, Number(ln[1]))); return { from: l.from, to: l.to }; }
  const path = /^([\w.[\]]+):/.exec(err)?.[1]?.split(".").map((s) => s.replace(/\[\d+\]$/, "")) ?? [];
  const key = path[path.length - 1];
  if (key) {
    for (let n = 1; n <= doc.lines; n++) {
      const l = doc.line(n), i = l.text.search(new RegExp(`(^|[\\s{,])${key}\\s*:`));
      if (i >= 0) { const s = l.from + l.text.indexOf(key, i); return { from: s, to: s + key.length }; }
    }
  }
  return { from: 0, to: Math.min(doc.length, doc.line(1).to) };
}

/**
 * @param parent DOM element
 * @param opts.doc initial text, opts.schema JSON Schema, opts.compile(text) -> {errors}, opts.onChange(text)
 */
export function createYamlEditor(parent, { doc, schema, compile, onChange }) {
  let timer = null;
  const view = new EditorView({
    parent,
    doc,
    extensions: [
      basicSetup,
      keymap.of([indentWithTab]),
      yaml(),
      lintGutter(),
      linter((v) => compile(v.state.doc.toString()).errors.map((e) => ({ ...locate(v.state.doc, e), severity: "error", message: e })), { delay: 300 }),
      autocompletion({ override: [completions(schema)] }),
      hover(schema),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        clearTimeout(timer);
        timer = setTimeout(() => onChange(u.state.doc.toString()), 350);
      }),
      EditorView.theme({ "&": { fontSize: "12.5px", border: "1px solid #e3e3e3", borderRadius: "6px" }, ".cm-scroller": { fontFamily: "ui-monospace, Menlo, monospace" } }),
    ],
  });
  return {
    get text() { return view.state.doc.toString(); },
    set text(t) { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t } }); },
  };
}
