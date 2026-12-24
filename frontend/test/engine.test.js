import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Editor } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { history, undo } from '@tiptap/pm/history';
import { getSchema, createExtensions } from '../src/md/schema.js';
import { createEngine, equivalent } from '../src/md/engine.js';

const schema = getSchema();
const engine = createEngine(schema);
const load = (text) => engine.parse(text).doc;
const types = (doc) => doc.content.content.map((n) => n.type.name);

// position and node of the first textblock containing `needle`
function at(doc, needle) {
  let hit;
  doc.descendants((node, pos) => {
    if (!hit && node.isTextblock && node.textContent.includes(needle)) hit = { node, pos, start: pos + 1 + node.textContent.indexOf(needle) };
  });
  assert.ok(hit, `no text "${needle}"`);
  return hit;
}
// (positions assume only text precedes the needle inside its block, atoms counted as they appear)
function find(doc, needle) {
  let range;
  doc.descendants((node, pos) => {
    if (!range && node.isText && node.text.includes(needle)) {
      const from = pos + node.text.indexOf(needle);
      range = [from, from + needle.length];
    }
  });
  assert.ok(range, `no text "${needle}"`);
  return range;
}
const state = (doc) => EditorState.create({ doc });
const replace = (doc, needle, text) => state(doc).tr.insertText(text, ...find(doc, needle)).doc;
function nodesOf(doc, name) {
  const found = [];
  doc.descendants((node, pos) => { if (node.type.name === name) found.push({ node, pos }); });
  return found;
}
const setAttrs = (doc, { node, pos }, attrs) => state(doc).tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...attrs }).doc;
const remove = (doc, { node, pos }) => state(doc).tr.delete(pos, pos + node.nodeSize).doc;

/** serialize `doc`, check it reads back with the same meaning, return the text */
function write(doc) {
  const out = engine.serialize(doc);
  const again = createEngine(schema).parse(out).doc;
  assert.ok(equivalent(again, doc), `does not read back:\n${out}\n${doc}\n${again}`);
  return out;
}

const everything = `---
title: Sample
tags: [a, b]
---

# Title ##
Setext
===

A paragraph that is *hard* wrapped at
some column, with __bold__, \`co|de\`, ~~gone~~, <kbd>K</kbd> and [a ref][r].
Two spaces  
and a backslash\\
break.

- one
- [ ] task
- [x] done
  continued
  1. nested a
  2. nested b

- loose

> quote
lazy line
>
> * inner

| Name | Value |
|:-----|------:|
| a    | x \\| y |
| b    |     2 |

~~~~js title
code \`\`\` here
~~~~

    indented code

* * *
<div align="center">
  <b>hi</b>
</div>

[r]: http://example.com "T"
[^1]: A footnote
    continued.

$$
x_1 + y^*
$$
![img](pics/a.png "t") <http://example.com> $a_b$ [sp](<a b.md>) [![badge](b.svg)](http://x)
`;

test('untouched documents are written back byte for byte', () => {
  for (const text of [
    everything, '', '\n', '   \n\n', 'no newline', 'a\n\n\n', '\n\nlead\n', '- a\n-\n- c\n', '>\n', '- \n', '1. one\n1. two\n',
    '\ttab code\n', 'a\tb\n- x\n\n\ty\n', '| a |\n|---|\n| 1 | 2 |\n', '---\nnot closed\n', '```\nunclosed\n', 'x\ry\n',
  ]) assert.equal(engine.serialize(load(text)), text, JSON.stringify(text));
});

test('each construct becomes the expected node', () => {
  const doc = load(everything);
  assert.deepEqual(types(doc), [
    'rawBlock', 'heading', 'heading', 'paragraph', 'bulletList', 'blockquote', 'table', 'codeBlock', 'codeBlock',
    'horizontalRule', 'rawBlock', 'rawBlock', 'rawBlock', 'rawBlock', 'paragraph',
  ]);
  assert.deepEqual(nodesOf(doc, 'rawBlock').map((r) => r.node.attrs.kind), ['frontmatter', 'html', 'refdef', 'footnote', 'math']);
  assert.deepEqual(nodesOf(doc, 'listItem').map((r) => r.node.attrs.checked), [null, false, true, null, null, null, null]);
  assert.equal(nodesOf(doc, 'softBreak').length, 4);
  assert.equal(nodesOf(doc, 'hardBreak').length, 2);
  assert.deepEqual(nodesOf(doc, 'tableHeader').map((c) => c.node.attrs.align), ['left', 'right']);
});

test('generating everything from scratch keeps the meaning', () => {
  const doc = load(everything);
  const fresh = engine.serialize(doc, { fresh: true });
  assert.ok(equivalent(createEngine(schema).parse(fresh).doc, doc), fresh);
});

test('changing a word in a wrapped paragraph changes only that line', () => {
  const text = 'Intro\n\nThe quick brown fox\njumps over the lazy dog\nand *keeps*   running.\n\nOutro\n';
  assert.equal(write(replace(load(text), 'lazy', 'sleepy')), text.replace('lazy', 'sleepy'));
});

test('editing keeps the author\'s inline style', () => {
  const text = 'a __b__ _c_ `d` <b>e</b> [f](g.md "h") [i][r] <http://j> $k_l$ end\nnext  \nlast\n\n[r]: u\n';
  assert.equal(write(replace(load(text), 'end', 'END')), text.replace('end', 'END'));
});

test('headings keep their style', () => {
  const text = 'Title\n=====\n\n## Sub ##\n\nbody\n';
  assert.equal(write(replace(load(text), 'Title', 'New')), text.replace('Title', 'New'));
  assert.equal(write(replace(load(text), 'Sub', 'Part')), text.replace('Sub', 'Part'));
});

test('a block that abuts its neighbours stays that way', () => {
  const text = 'Intro:\n- a\n- b\n# H\ntext\n';
  assert.equal(write(replace(load(text), 'Intro', 'Start')), text.replace('Intro', 'Start'));
  assert.equal(write(replace(load(text), 'b', 'c')), 'Intro:\n- a\n- c\n# H\ntext\n');
  assert.equal(write(replace(load(text), 'text', 'words')), text.replace('text', 'words'));
});

test('toggling a checkbox changes one line', () => {
  const text = '- [ ] one\n- [X] two\n  more\n- plain\n';
  const doc = load(text);
  const items = nodesOf(doc, 'listItem');
  assert.equal(write(setAttrs(doc, items[0], { checked: true })), text.replace('[ ]', '[x]'));
  assert.equal(write(setAttrs(doc, items[1], { checked: false })), text.replace('[X]', '[ ]'));
  assert.equal(write(setAttrs(doc, items[2], { checked: false })), text.replace('- plain', '- [ ] plain'));
  assert.equal(write(setAttrs(doc, items[0], { checked: null })), text.replace('[ ] ', ''));
});

test('editing one table cell leaves the other rows alone', () => {
  const text = '| Name  |  Qty | Note |\n|:------|-----:|------|\n| apple |    1 | a\\|b |\n|pear|2|<br>x|\n';
  assert.equal(write(replace(load(text), 'apple', 'fig')), text.replace('| apple |', '| fig   |'));
  assert.equal(write(replace(load(text), 'pear', 'kiwi')), text.replace('pear', ' kiwi '));
  assert.equal(write(replace(load(text), 'Name', 'Fruit')), text.replace('| Name  |', '| Fruit |'));
  assert.equal(write(replace(load(text), 'apple', 'a|b')), text.replace('| apple |', '| a\\|b  |'));
});

test('adding and removing table rows and columns', () => {
  const text = '| a | b |\n|:--|--:|\n| 1 | 2 |\n| 3 | 4 |\n';
  const doc = load(text);
  const rows = nodesOf(doc, 'tableRow');
  assert.equal(write(remove(doc, rows[1])), '| a | b |\n|:--|--:|\n| 3 | 4 |\n');
  const empty = schema.nodes.tableRow.create(null, ['left', 'right'].map((align) => schema.nodes.tableCell.create({ align }, schema.nodes.paragraph.create())));
  const added = state(doc).tr.insert(rows[2].pos + rows[2].node.nodeSize, empty).doc;
  assert.equal(write(added), text + '|  |  |\n');
  const tr = state(doc).tr;
  for (const row of [...rows].reverse()) {
    const cell = row.node.lastChild;
    const end = row.pos + row.node.nodeSize - 1;
    tr.delete(end - cell.nodeSize, end);
  }
  assert.equal(write(tr.doc), '| a |\n| :-- |\n| 1 |\n| 3 |\n');
});

test('editing one item of a nested list leaves its siblings alone', () => {
  const text = '*   first\n*   second\n    wrapped\n\n    + deep one\n    + deep two\n\n*   third\n\nafter\n';
  assert.equal(write(replace(load(text), 'deep two', 'changed')), text.replace('deep two', 'changed'));
  assert.equal(write(replace(load(text), 'third', 'THIRD')), text.replace('third', 'THIRD'));
});

test('editing inside a quote', () => {
  const text = '> # T\n> line one\n> line two\n>\n> - x\n>   - y\n';
  assert.equal(write(replace(load(text), 'two', '2')), text.replace('two', '2'));
  assert.equal(write(replace(load(text), 'y', 'z')), text.replace('y', 'z'));
});

test('a list that skips numbers keeps them', () => {
  const doc = load('4. a\n\ntext\n\n19. b\n20. c\n22. d\n38. e\n');
  assert.equal(write(replace(doc, 'c', 'C')), '4. a\n\ntext\n\n19. b\n20. C\n22. d\n38. e\n');
  assert.equal(write(remove(doc, nodesOf(doc, 'listItem')[2])), '4. a\n\ntext\n\n19. b\n22. d\n38. e\n');
  assert.equal(write(replace(load('1. a\n2. b\n2. c\n'), 'a', 'A')), '1. A\n2. b\n2. c\n');
});

test('ordered numbers are kept when consistent and renumbered when not', () => {
  const text = '3. c\n4. d\n5. e\n';
  const doc = load(text);
  assert.equal(write(remove(doc, nodesOf(doc, 'listItem')[1])), '3. c\n4. e\n');
  assert.equal(write(remove(doc, nodesOf(doc, 'listItem')[0])), '3. d\n4. e\n');
  const same = load('1. a\n1. b\n1. c\n');
  assert.equal(write(replace(same, 'b', 'B')), '1. a\n1. B\n1. c\n');
  assert.equal(write(remove(same, nodesOf(same, 'listItem')[0])), '1. b\n1. c\n');
  const ten = load('9) a\n10) b\n    c\n');
  const inserted = state(ten).tr.insert(1, schema.nodes.listItem.create(null, schema.nodes.paragraph.create(null, schema.text('z')))).doc;
  assert.equal(write(inserted), '9) z\n10) a\n11) b\n    c\n');
});

test('delete, insert and split blocks', () => {
  const text = '# H\n\nfirst\n\nsecond one\n\n\nthird\n';
  const doc = load(text);
  const [first, , third] = nodesOf(doc, 'paragraph');
  assert.equal(write(remove(doc, first)), '# H\n\nsecond one\n\n\nthird\n');
  assert.equal(write(remove(doc, third)), '# H\n\nfirst\n\nsecond one\n');
  assert.equal(write(remove(doc, nodesOf(doc, 'heading')[0])), 'first\n\nsecond one\n\n\nthird\n');
  const added = state(doc).tr.insert(first.pos, schema.nodes.paragraph.create(null, schema.text('new'))).doc;
  assert.equal(write(added), '# H\n\nnew\n\nfirst\n\nsecond one\n\n\nthird\n');
  const split = state(doc).tr.split(at(doc, 'one').start).doc;
  assert.equal(write(split), '# H\n\nfirst\n\nsecond\n\none\n\n\nthird\n');
  // an empty paragraph (Enter pressed, nothing typed) writes nothing
  const enter = state(doc).tr.insert(doc.content.size, schema.nodes.paragraph.create()).doc;
  assert.equal(write(enter), text);
});

test('splitting a list item adds one line', () => {
  const doc = load('- alpha beta\n- gamma\n');
  const split = state(doc).tr.split(at(doc, ' beta').start, 2).doc;
  assert.equal(write(split), '- alpha\n- beta\n- gamma\n');
});

test('bolding a word', () => {
  const text = 'one two\nthree _four_\n';
  const doc = load(text);
  const bold = state(doc).tr.addMark(...find(doc, 'two'), schema.marks.bold.create()).doc;
  assert.equal(write(bold), 'one **two**\nthree _four_\n');
  const italic = state(doc).tr.addMark(...find(doc, 'hre'), schema.marks.italic.create({ markup: '_' })).doc;
  assert.equal(write(italic), 'one two\nt*hre*e _four_\n');
});

test('literal text that looks like Markdown is escaped', () => {
  for (const [typed, written] of [
    ['*not italic*', '\\*not italic\\*'],
    ['_no_', '\\_no\\_'],
    ['snake_case_name', 'snake_case_name'],
    ['2 * 3', '2 * 3'],
    ['[x](y)', '\\[x](y)'],
    ['# not a heading', '\\# not a heading'],
    ['1. not a list', '1\\. not a list'],
    ['- not a list', '\\- not a list'],
    ['> not a quote', '\\> not a quote'],
    ['a ` tick', 'a ` tick'],
    ['a `b` c', 'a \\`b\\` c'],
    ['<b>', '\\<b>'],
    ['C:\\Users\\me', 'C:\\Users\\me'],
    ['&amp; literally', '\\&amp; literally'],
    ['---', '\\---'],
  ]) {
    const doc = load('x\n\ny\n');
    const edited = replace(doc, 'y', typed);
    assert.equal(write(edited), `x\n\n${written}\n`, typed);
    assert.equal(createEngine(schema).parse(`x\n\n${written}\n`).doc.child(1).textContent, typed);
  }
});

test('pipes in cells and backticks in code', () => {
  const table = load('| a |\n|---|\n| b |\n');
  assert.equal(write(replace(table, 'b', 'x | y')), '| a |\n|---|\n| x \\| y |\n');
  const doc = load('see `this` now\n\n```\ncode\n```\n');
  assert.equal(write(replace(doc, 'this', 'a ` b')), 'see ``a ` b`` now\n\n```\ncode\n```\n');
  assert.equal(write(replace(doc, 'this', '`x`')), 'see `` `x` `` now\n\n```\ncode\n```\n');
  assert.equal(write(replace(doc, 'code', '```\ninside\n```')), 'see `this` now\n\n````\n```\ninside\n```\n````\n');
});

test('trailing space while typing does not add escapes', () => {
  assert.equal(write(replace(load('a_b c\n'), 'c', 'd ')), 'a_b d\n');
});

test('code blocks and raw blocks edit as plain text', () => {
  const doc = load(everything);
  assert.equal(write(replace(doc, 'title: Sample', 'title: Other')), everything.replace('Sample', 'Other'));
  assert.equal(write(replace(doc, 'here', 'there')), everything.replace('here', 'there'));
  assert.equal(write(replace(doc, 'indented code', 'still indented')), everything.replace('indented code', 'still indented'));
  assert.equal(write(replace(doc, 'x_1', 'x_2')), everything.replace('x_1', 'x_2'));
});

test('blank files and missing final newlines', () => {
  const typed = (text) => {
    const doc = load(text);
    return engine.serialize(state(doc).tr.insertText('hi', doc.content.size - 1).doc);
  };
  assert.equal(typed(''), 'hi\n');
  assert.equal(typed('\n\n'), '\n\nhi\n');
  assert.equal(typed('oh'), 'ohhi');
  const doc = load('only\n');
  assert.equal(engine.serialize(state(doc).tr.delete(1, doc.content.size - 1).doc), '');
  assert.equal(write(replace(load('only'), 'only', 'one')), 'one');
});

test('undo restores the original bytes', () => {
  const doc = load(everything);
  let current = EditorState.create({ doc, plugins: [history()] });
  const dispatch = (tr) => { current = current.apply(tr); };
  dispatch(current.tr.delete(0, doc.child(0).nodeSize + doc.child(1).nodeSize));
  dispatch(current.tr.insertText('Z', ...find(current.doc, 'nested b')));
  assert.notEqual(engine.serialize(current.doc), everything);
  while (undo(current, dispatch));
  assert.equal(engine.serialize(current.doc), everything);
});

test('one engine can hold several parses', () => {
  const a = load('one\n\n\ntwo');
  load('other\n');
  assert.equal(engine.serialize(replace(a, 'two', '2')), 'one\n\n\n2');
});

test('editor commands: task lists and tables', () => {
  const editor = new Editor({ element: null, extensions: createExtensions(), content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'buy milk' }] }] } });
  const type = (text) => editor.commands.command(({ tr }) => !!tr.insertText(text));
  const own = createEngine(editor.schema);
  const out = () => own.serialize(editor.state.doc, { fresh: true });
  assert.ok(editor.commands.toggleTaskList());
  assert.equal(out(), '- [ ] buy milk\n');
  assert.ok(editor.commands.toggleChecked());
  assert.equal(out(), '- [x] buy milk\n');
  assert.ok(editor.commands.toggleTaskList());
  assert.equal(out(), '- buy milk\n');
  editor.commands.setTextSelection(TextSelection.atEnd(editor.state.doc).from);
  editor.commands.splitListItem('listItem', { checked: false });
  type('eggs');
  assert.equal(out(), '- buy milk\n- [ ] eggs\n');
  editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] });
  editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
  type('h');
  assert.equal(out(), '| h |  |\n| --- | --- |\n|  |  |\n');
  editor.destroy();
});

test('a large file is quick', () => {
  const text = everything.replace(/^---[\s\S]*?---\n/, '').repeat(600);
  assert.ok(text.length > 300_000);
  let start = performance.now();
  const doc = load(text);
  assert.equal(engine.serialize(doc), text);
  assert.ok(performance.now() - start < 2000);
  const edited = replace(doc, 'hard', 'soft');
  start = performance.now();
  engine.serialize(edited);
  assert.ok(performance.now() - start < 250);
});
