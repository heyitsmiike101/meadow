// TipTap extensions for Meadow's Markdown editor. Importable in node: the DOM is only touched by renderHTML/node views.
// Attributes marked "style" remember how the author wrote something, so an edited block keeps that style.
import { Node, Mark, Extension, InputRule, getSchema as tiptapSchema, mergeAttributes } from '@tiptap/core';
import { Blockquote } from '@tiptap/extension-blockquote';
import { Document } from '@tiptap/extension-document';
import { Paragraph } from '@tiptap/extension-paragraph';
import { Text } from '@tiptap/extension-text';
import { ListKeymap } from '@tiptap/extension-list';
import { Bold } from '@tiptap/extension-bold';
import { Italic } from '@tiptap/extension-italic';
import { Strike } from '@tiptap/extension-strike';
import { Code } from '@tiptap/extension-code';
import { CodeBlock } from '@tiptap/extension-code-block';
import { Heading } from '@tiptap/extension-heading';
import { HardBreak } from '@tiptap/extension-hard-break';
import { HorizontalRule } from '@tiptap/extension-horizontal-rule';
import { BulletList, OrderedList, ListItem } from '@tiptap/extension-list';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { Placeholder, Dropcursor, Gapcursor, UndoRedo } from '@tiptap/extensions';

const style = (def) => ({ default: def, rendered: false });
const withAttrs = (ext, attrs, more = {}) => ext.extend({
  addAttributes() { return { ...this.parent?.(), ...attrs }; },
  ...more,
});

const SoftBreak = Node.create({
  name: 'softBreak',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  addAttributes() { return { indent: style('') }; },
  parseHTML() { return [{ tag: 'span[data-soft-break]' }]; },
  renderHTML() { return ['span', { 'data-soft-break': '' }, ' ']; },
  renderText() { return '\n'; },
});

const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  content: 'text*',
  marks: '',
  code: true,
  defining: true,
  addAttributes() {
    return {
      kind: {
        default: 'other',
        parseHTML: (el) => el.getAttribute('data-raw') || 'other',
        renderHTML: (a) => ({ 'data-raw': a.kind }),
      },
    };
  },
  parseHTML() { return [{ tag: 'pre[data-raw]', priority: 60, preserveWhitespace: 'full' }]; },
  renderHTML({ HTMLAttributes }) { return ['pre', HTMLAttributes, ['code', 0]]; },
});

const RawInline = Mark.create({
  name: 'rawInline',
  inclusive: false,
  parseHTML() { return [{ tag: 'span[data-raw-inline]' }]; },
  renderHTML() { return ['span', { 'data-raw-inline': '' }, 0]; },
});

const listItemsInSelection = (state) => {
  const found = new Map();
  for (const range of state.selection.ranges) {
    const from = range.$from.pos;
    const to = range.$to.pos;
    state.doc.nodesBetween(from, to, (node, pos) => {
      // only the innermost item that holds a selected text block
      if (node.isTextblock) {
        const $p = state.doc.resolve(pos);
        for (let d = $p.depth; d > 0; d--) {
          if ($p.node(d).type.name === 'listItem') { found.set($p.before(d), $p.node(d)); break; }
        }
      }
    });
  }
  return [...found];
};

const TaskListItem = ListItem.extend({
  content: 'block+',
  addAttributes() {
    return {
      checked: {
        default: null,
        keepOnSplit: false,
        parseHTML: (el) => {
          const v = el.getAttribute('data-checked');
          return v === null ? null : v === 'true';
        },
        renderHTML: (a) => (a.checked === null ? {} : { 'data-checked': String(a.checked) }),
      },
      box: style('x'),
      num: { default: null, rendered: false, keepOnSplit: false },
      lead: style(''),
      pad: style(' '),
    };
  },
  addCommands() {
    return {
      // Flip the checkbox of the item at `pos` (or the item holding the cursor).
      toggleChecked: (pos) => ({ state, tr, dispatch }) => {
        const items = pos == null ? listItemsInSelection(state) : [[pos, state.doc.nodeAt(pos)]];
        let done = false;
        for (const [p, node] of items) {
          if (!node || node.type.name !== 'listItem' || node.attrs.checked === null) continue;
          if (dispatch) tr.setNodeMarkup(p, undefined, { ...node.attrs, checked: !node.attrs.checked });
          done = true;
        }
        return done;
      },
      // Turn the selected lines into a task list, or a task list back into plain bullets.
      toggleTaskList: () => ({ state, chain }) => {
        const items = listItemsInSelection(state);
        if (!items.length) {
          return chain().toggleBulletList().command(({ state: s, tr }) => {
            for (const [p, node] of listItemsInSelection(s)) tr.setNodeMarkup(p, undefined, { ...node.attrs, checked: false });
            return true;
          }).run();
        }
        const allTasks = items.every(([, n]) => n.attrs.checked !== null);
        return chain().command(({ tr }) => {
          for (const [p, node] of items) {
            tr.setNodeMarkup(p, undefined, { ...node.attrs, checked: allTasks ? null : node.attrs.checked ?? false });
          }
          return true;
        }).run();
      },
    };
  },
  addKeyboardShortcuts() {
    const parent = this.parent?.() ?? {};
    return {
      ...parent,
      Enter: () => {
        const { $from } = this.editor.state.selection;
        const item = $from.depth > 1 ? $from.node(-1) : null;
        const task = item?.type.name === this.name && item.attrs.checked !== null;
        return this.editor.commands.splitListItem(this.name, task ? { checked: false } : {});
      },
    };
  },
  addInputRules() {
    return [
      ...(this.parent?.() ?? []),
      // "[ ] " or "[x] " at the start of a list item makes it a task
      new InputRule({
        find: /^\[([ xX]?)\]\s$/,
        handler: ({ state, range, match }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth < 2 || $from.node(-1).type.name !== this.name || $from.index(-1) !== 0) return null;
          const item = $from.node(-1);
          const pos = $from.before(-1);
          state.tr.delete(range.from, range.to)
            .setNodeMarkup(pos, undefined, { ...item.attrs, checked: match[1].toLowerCase() === 'x' });
        },
      }),
    ];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const dom = document.createElement('li');
      const label = document.createElement('label');
      const box = document.createElement('input');
      const content = document.createElement('div');
      box.type = 'checkbox';
      label.contentEditable = 'false';
      label.append(box);
      dom.append(label, content);
      const paint = () => {
        const { checked } = current.attrs;
        label.hidden = checked === null;
        box.checked = checked === true;
        if (checked === null) dom.removeAttribute('data-checked');
        else dom.setAttribute('data-checked', String(checked));
      };
      box.addEventListener('mousedown', (e) => e.preventDefault());
      box.addEventListener('change', () => {
        if (!editor.isEditable) { paint(); return; }
        editor.commands.toggleChecked(getPos());
      });
      paint();
      return {
        dom,
        contentDOM: content,
        update(next) {
          if (next.type !== current.type) return false;
          current = next;
          paint();
          return true;
        },
        ignoreMutation: (m) => label.contains(m.target),
      };
    };
  },
});

const align = {
  default: null,
  parseHTML: (el) => el.style.textAlign || el.getAttribute('align') || null,
  renderHTML: (a) => (a.align ? { style: `text-align: ${a.align}` } : {}),
};

/**
 * @param {{placeholder?: string, imageSrc?: (src: string) => string}} [options]
 *   imageSrc maps the Markdown image target to the URL the view loads (e.g. /local-image?src=...).
 */
export function createExtensions({ placeholder = '', imageSrc = (s) => s } = {}) {
  const MdImage = Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        src: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-src') ?? el.getAttribute('src'),
          renderHTML: (a) => ({ 'data-src': a.src, src: imageSrc(a.src ?? '') }),
        },
        suffix: style(null),
        of: style(null),
      };
    },
    renderHTML({ HTMLAttributes }) { return ['img', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes)]; },
  });

  return [
    // What StarterKit would add beyond the ones listed below, without bundling the rest of it.
    Blockquote, Document, Dropcursor, Gapcursor, UndoRedo, ListKeymap, Paragraph, Text,
    withAttrs(Heading, { setext: style(false), underline: style(null), closing: style('') }),
    withAttrs(CodeBlock, { info: style(''), fence: style('```'), indent: style('') }),
    withAttrs(HorizontalRule, { markup: style('---') }),
    withAttrs(HardBreak, { markup: style('\\'), indent: style('') }),
    SoftBreak,
    RawBlock,
    withAttrs(BulletList, { bullet: style('-'), tight: style(true) }),
    withAttrs(OrderedList, { delim: style('.'), tight: style(true) }),
    TaskListItem,
    Table.configure({ resizable: false }),
    TableRow,
    withAttrs(TableHeader, { align }, { content: 'paragraph' }),
    withAttrs(TableCell, { align }, { content: 'paragraph' }),
    MdImage.configure({ inline: true, allowBase64: true }),
    withAttrs(Link, { suffix: style(null), of: style(null) }).configure({
      openOnClick: false, autolink: false, linkOnPaste: false,
    }),
    withAttrs(Bold, { markup: style('**') }),
    withAttrs(Italic, { markup: style('*') }),
    Strike,
    withAttrs(Code, { ticks: style(1), pad: style(false) }, { excludes: '' }),
    RawInline,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
  ];
}

export const extensions = createExtensions();
export const getSchema = (exts = extensions) => tiptapSchema(exts);
