// Markdown <-> ProseMirror for Meadow. No DOM needed.
//
// Rule 1: untouched blocks are written back byte for byte. parse() remembers each block's source in a WeakMap
// keyed by the (immutable) ProseMirror node, so the doc it returns must reach the editor as is: use loadDocument()
// or EditorState.create({doc}), never setContent(doc.toJSON()).
import { EditorState } from '@tiptap/pm/state';
import { parseDocument } from './parse.js';
import { createSerializer } from './serialize.js';

export { equivalent } from './inline.js';

export function createEngine(schema) {
  const entries = new WeakMap();
  const serializer = createSerializer(schema, entries);
  let last = null;

  function parse(text) {
    let result;
    try {
      result = parseDocument(schema, text, entries);
      result.doc.check();
    } catch {
      // never fail to open a file: show the whole text as one raw block
      result = fallback(text);
    }
    result.sib.refs = result.refs;
    last = result.sib;
    return { doc: result.doc };
  }

  function fallback(text) {
    const eof = text.endsWith('\n');
    const lines = (eof ? text.slice(0, -1) : text).split('\n').map((t) => ({ p: '', t }));
    const node = schema.nodes.rawBlock.create({ kind: 'other' }, schema.text(lines.map((l) => l.t).join('\n') || ' '));
    const sib = { kids: [], lead: [], tail: [], ctx: '', eof, blank: false };
    const entry = { node, lines, ctx: '', sib, index: 0, gap: [], before: [], next: null, prevType: null, nextType: null };
    sib.kids.push(entry);
    entries.set(node, entry);
    return { doc: schema.nodes.doc.create(null, node), sib, refs: undefined };
  }

  /** @param {{fresh?: boolean}} [options] fresh: ignore stored source and generate everything (for tests). */
  function serialize(doc, { fresh = false } = {}) {
    // the parse this doc came from: that of any block still unchanged, else the latest one
    let root = last;
    const docSib = () => {
      for (let i = 0; i < doc.childCount; i++) {
        const sib = entries.get(doc.child(i))?.sib;
        if (sib?.eof !== undefined) return (root = sib);
      }
      return root;
    };
    const env = { fresh, docSib, refs: docSib()?.refs };
    const lines = serializer.blocks(doc, '', env, null, false);
    if (!lines.length) return '';
    const text = lines.map((l) => l.p + l.t).join('\n');
    // a file that was empty gets a final newline once it has content
    const eof = fresh || !root || root.eof || (root.blank && root.lead.length === 0);
    return eof ? text + '\n' : text;
  }

  /** The stored source of an unchanged block (without container prefixes), or undefined. For tests. */
  const sourceLines = (node) => entries.get(node)?.lines.map((l) => l.t);

  return { parse, serialize, sourceLines };
}

/** Put a parsed doc into a TipTap editor without copying nodes, with an empty undo history. */
export function loadDocument(editor, doc) {
  editor.view.updateState(EditorState.create({ doc, plugins: editor.state.plugins }));
}
