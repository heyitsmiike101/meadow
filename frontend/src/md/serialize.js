// ProseMirror doc -> Markdown. Untouched blocks are written from their stored source; only the rest is generated.
import { Fragment } from '@tiptap/pm/model';
import { markdown, splitRow, TASK } from './parse.js';
import { inlineMarkdown, firstFaithful, parseInline, signature } from './inline.js';

const isEmptyParagraph = (n) => n.type.name === 'paragraph' && n.childCount === 0;
const isList = (n) => n.type.name === 'bulletList' || n.type.name === 'orderedList';

// may `next` follow `prev` with no blank line without the two running together?
function canAbut(prev, next) {
  const a = prev.type.name;
  const b = next.type.name;
  if (b === 'heading') return !next.attrs.setext || a === 'heading';
  if (b === 'codeBlock') return next.attrs.fence !== null || a === 'heading';
  if (b === 'blockquote') return a !== 'blockquote';
  if (isList(next)) return (b === 'bulletList' || next.attrs.start === 1) && !isEmptyParagraph(next.firstChild.firstChild);
  if (b === 'table') return a === 'heading' || a === 'paragraph';
  if (b === 'horizontalRule' && a === 'paragraph') return false;
  if (a === 'heading' || a === 'horizontalRule') return true;
  if (a === 'codeBlock') return prev.attrs.fence !== null;
  return false;
}

const blankLine = (ctx) => ({ p: ctx.trimEnd(), t: '' });

// stored lines, moved to the current container prefix if the block changed depth
function place(lines, from, ctx) {
  if (from === ctx) return lines;
  return lines.map(({ t }) => ({ p: /\S/.test(t) ? ctx : ctx.trimEnd(), t }));
}

const plainLines = (text, ctx) => text.split('\n').map((t) => ({ p: /\S/.test(t) ? ctx : ctx.trimEnd(), t }));

export function createSerializer(schema, entries) {
  // Find, for each child, the source it came from (same node, or an equal node after undo/redo)
  // and, for changed ones, the original they replaced (their "ghost").
  function align(children, preferred) {
    const found = children.map((c) => entries.get(c));
    const sib = preferred ?? found.find(Boolean)?.sib;
    const ghosts = new Array(children.length);
    if (!sib) return { found, ghosts, sib };
    const used = new Set(found.filter(Boolean));
    const nextAnchor = new Array(children.length);
    let anchor = sib.kids.length;
    for (let i = children.length - 1; i >= 0; i--) {
      nextAnchor[i] = anchor;
      if (found[i]?.sib === sib) anchor = found[i].index;
    }
    let after = 0;
    for (let i = 0; i < children.length; i++) {
      if (!found[i]) {
        const type = children[i].type;
        const limit = Math.max(nextAnchor[i], after);
        let match;
        let near;
        for (let k = after; k < limit; k++) {
          const e = sib.kids[k];
          if (used.has(e) || e.node.type !== type) continue;
          if (e.node.eq(children[i])) { match = e; break; }
          near ??= e;
        }
        if (match) { found[i] = match; used.add(match); }
        else if (near) { ghosts[i] = near; used.add(near); }
      }
      const here = found[i] ?? ghosts[i];
      if (here?.sib === sib) after = here.index + 1;
    }
    return { found, ghosts, sib };
  }

  function gapBetween(a, b, prev, node, ctx, tight) {
    let gap = null;
    if (a && b && a.next === b) gap = a.gap;
    // (a brand new block has no spacing of its own: what follows the previous one belongs to its old neighbour)
    else if (a && b && a.nextType === node.type.name) gap = a.gap;
    else if (b && b.prevType === prev.type.name) gap = b.before;
    // an empty first item cannot interrupt a paragraph: it would become part of its text
    const merges = prev.type.name === 'paragraph' && isList(node) && isEmptyParagraph(node.firstChild.firstChild);
    if (gap && !(merges && !gap.length)) {
      const source = a && gap === a.gap ? a : b;
      if (gap.length || canAbut(prev, node) || (a && b && a.next === b && a.node.type === prev.type && b.node.type === node.type)) {
        return place(gap, source.ctx, ctx);
      }
    }
    return tight && canAbut(prev, node) ? [] : [blankLine(ctx)];
  }

  // lines for a sequence of sibling blocks
  function blocks(parent, ctx, env, ghost, tight) {
    const children = [];
    parent.forEach((c) => children.push(c));
    const { found, ghosts, sib } = env.fresh
      ? { found: [], ghosts: [], sib: null }
      : align(children, ghost?.childSib ?? (parent.type.name === 'doc' ? env.docSib(children) : null));
    const out = sib ? [...place(sib.lead, sib.ctx, ctx)] : [];
    let prev = null;
    let prevEntry = null;
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (isEmptyParagraph(node)) continue;
      const entry = found[i];
      const here = entry ?? ghosts[i];
      if (prev) out.push(...gapBetween(prevEntry, here, prev, node, ctx, tight));
      const lines = entry ? place(entry.lines, entry.ctx, ctx) : generate(node, ctx, env, ghosts[i], prev, !out.length && parent.type.name === 'doc');
      for (const line of lines) out.push(line);
      prev = node;
      prevEntry = here;
    }
    if (prev && sib) out.push(...place(sib.tail, sib.ctx, ctx));
    return out;
  }

  function generate(node, ctx, env, ghost, prev, atStart) {
    const a = node.attrs;
    switch (node.type.name) {
      case 'paragraph':
        return plainLines(paragraph(node, env), ctx);
      case 'heading':
        return plainLines(heading(node, env), ctx);
      case 'horizontalRule': {
        // "---" on the first line would read as frontmatter
        const markup = atStart && /^---/.test(a.markup) ? '***' : a.markup;
        return plainLines(markup, ctx);
      }
      case 'codeBlock':
        return codeBlock(node, ctx, prev);
      case 'rawBlock':
        return plainLines(node.textContent, ctx);
      case 'blockquote': {
        const lines = blocks(node, ctx + '> ', env, ghost, false);
        return lines.length ? lines : [{ p: ctx + '>', t: '' }];
      }
      case 'bulletList':
      case 'orderedList':
        return list(node, ctx, env, ghost, prev);
      case 'table':
        return table(node, ctx, env, ghost);
      default:
        return plainLines(node.textContent, ctx);
    }
  }

  const tokensOf = (text, env) => markdown.parse(text, { references: env.refs });

  function paragraph(node, env) {
    const wanted = signature(node);
    return firstFaithful(
      (opts) => inlineMarkdown(node, opts),
      (text) => {
        const t = tokensOf(text, env);
        return t.length === 3 && t[0].type === 'paragraph_open'
          && signature(schema.nodes.paragraph.create(null, parseInline(schema, t[1].content, env.refs))) === wanted;
      },
    );
  }

  function heading(node, env) {
    const { level, setext, underline, closing } = node.attrs;
    const useSetext = setext && level <= 2 && node.childCount > 0;
    const wanted = signature(node);
    const write = (opts) => {
      if (useSetext) {
        const char = level === 1 ? '=' : '-';
        const rule = underline?.[0] === char ? underline : char.repeat(3);
        return inlineMarkdown(node, opts) + '\n' + rule;
      }
      let body = inlineMarkdown(node, { ...opts, oneLine: true });
      if (opts.mode) body = body.replace(/(^|\s)(#+)$/, '$1\\$2');
      return '#'.repeat(level) + (body ? ' ' + body : '') + closing;
    };
    return firstFaithful(write, (text) => {
      const t = tokensOf(text, env);
      return t.length === 3 && t[0].type === 'heading_open'
        && signature(schema.nodes.heading.create({ level }, parseInline(schema, t[1].content, env.refs))) === wanted;
    });
  }

  function codeBlock(node, ctx, prev) {
    const { language, info, fence, indent } = node.attrs;
    const body = node.textContent;
    const rows = body === '' ? [] : body.split('\n');
    // an indented block would be swallowed by a preceding list or merge with another indented block
    const indented = fence === null && !language && body && !/^\s*\n|\n\s*$/.test(body)
      && !(prev && (isList(prev) || (prev.type.name === 'codeBlock' && prev.attrs.fence === null)));
    if (indented) return rows.map((t) => (t ? { p: ctx, t: '    ' + t } : blankLine(ctx)));
    const words = info.trim().split(/\s+/)[0] || null;
    const label = words === (language || null) ? info : language || '';
    let char = fence?.[0] ?? '`';
    if (char === '`' && label.includes('`')) char = '~';
    let n = Math.max(3, fence?.length ?? 3);
    for (const row of rows) {
      const run = new RegExp('^ {0,3}(\\' + char + '{3,})').exec(row);
      if (run) n = Math.max(n, run[1].length + 1);
    }
    const mark = char.repeat(n);
    return [indent + mark + label, ...rows.map((r) => (r ? indent + r : r)), indent + mark]
      .map((t) => ({ p: t ? ctx : ctx.trimEnd(), t }));
  }

  function list(node, ctx, env, ghost, prev) {
    const ordered = node.type.name === 'orderedList';
    const items = [];
    node.forEach((c) => items.push(c));
    const { found, ghosts, sib } = env.fresh
      ? { found: [], ghosts: [], sib: null }
      : align(items, ghost?.childSib);
    const loose = !node.attrs.tight;
    const originals = sib?.kids.map((k) => k.node.attrs.num) ?? items.map((n) => n.attrs.num);
    // "1. 1. 1." stays that way
    const repeated = ordered && originals.length > 1 && originals.every((n) => n !== null && n === originals[0]);
    // numbers someone chose are kept: all of them while no item came, went or moved, else those of a
    // list that skips numbers, where a new item takes the next free one
    const asWritten = items.length === originals.length && items.every((n, i) => n.attrs.num !== null && n.attrs.num === originals[i]);
    const gaps = !repeated && originals.every((n, i) => !i || n > originals[i - 1]) && originals.at(-1) - originals[0] >= originals.length;
    // two lists of the same kind in a row would merge into one
    let bullet = node.attrs.bullet;
    let delim = node.attrs.delim;
    if (prev && prev.type === node.type) {
      if (ordered && prev.attrs.delim === delim) delim = delim === '.' ? ')' : '.';
      if (!ordered && prev.attrs.bullet === bullet) bullet = bullet === '-' ? '*' : '-';
    }
    const start = ordered ? node.attrs.start : 0;
    const out = [];
    let number = start;
    items.forEach((item, i) => {
      if (ordered) {
        const num = item.attrs.num;
        if (i === 0) number = start;
        else if (!(repeated && num === start)) number += 1;
        if (repeated && (i === 0 || num === start || num === null)) number = start;
        if (i && (asWritten || (gaps && num > number))) number = num;
      }
      const entry = found[i];
      const here = entry ?? ghosts[i];
      if (i) {
        // an item that already had a neighbour keeps its spacing; a new one follows the list's tightness
        if (here?.prevType) out.push(...place(here.before, here.ctx, ctx));
        else if (loose) out.push(blankLine(ctx));
      }
      let lines = null;
      if (entry) lines = reuseItem(entry, ctx, ordered, number, ordered ? delim : bullet);
      lines ??= listItem(item, ctx, env, ghosts[i] ?? entry, ordered ? number + delim : bullet, !loose);
      for (const line of lines) out.push(line);
    });
    return out;
  }

  // an untouched item keeps its source; only its number may need to change
  function reuseItem(entry, ctx, ordered, number, mark) {
    const lines = place(entry.lines, entry.ctx, ctx);
    const first = lines[0];
    const m = first && /^([ \t]*)(\d{1,9}[.)]|[-+*])/.exec(first.t);
    if (!m || /\d/.test(m[2]) !== ordered) return null;
    const marker = ordered ? number + m[2].slice(-1) : m[2];
    if (ordered ? m[2].slice(-1) !== mark : m[2] !== mark) return null;
    if (marker === m[2] || Number(m[2].slice(0, -1)) === number) return lines;
    const shift = marker.length - m[2].length;
    return lines.map((l, i) => {
      if (i === 0) return { p: l.p, t: m[1] + marker + l.t.slice(m[0].length) };
      if (!/\S/.test(l.t) || shift === 0) return l;
      return { p: l.p, t: shift > 0 ? ' '.repeat(shift) + l.t : l.t.replace(new RegExp('^ {0,' + -shift + '}'), '') };
    });
  }

  function listItem(node, ctx, env, ghost, marker, tight) {
    const { lead, pad, checked, box } = node.attrs;
    const spaces = pad || ' ';
    const open = lead + marker + spaces;
    const inner = ctx + ' '.repeat(open.length);
    const lines = blocks(node, inner, env, ghost, tight).slice();
    let first = lines.length ? lines[0] : { p: inner, t: '' };
    const rest = first.p.startsWith(inner) ? first.p.slice(inner.length) : '';
    let body = rest + first.t;
    let child = null;
    node.forEach((c) => { if (!child && !isEmptyParagraph(c)) child = c; });
    if (checked !== null) {
      const mark = '[' + (checked ? box : ' ') + ']';
      if (!child || child.type.name === 'paragraph') body = body ? mark + ' ' + body : mark;
      else {
        lines.unshift({ p: inner, t: '' });
        body = mark;
      }
    } else if (child?.type.name === 'paragraph' && TASK.test(body)) body = '\\' + body;
    const head = body ? { p: ctx, t: open + body } : { p: ctx, t: (lead + marker).trimEnd() };
    if (lines.length) lines[0] = head;
    else lines.push(head);
    return lines;
  }

  function cell(node, env) {
    const block = node.firstChild;
    const wanted = signature(block);
    const text = firstFaithful(
      (opts) => inlineMarkdown(block, { ...opts, oneLine: false, table: true }).replace(/\n/g, ' '),
      (t) => signature(schema.nodes.paragraph.create(null, Fragment.from(parseInline(schema, t, env.refs, true))))
        === wanted.replace(/\["\\n",""\]/g, '[" ",""]'),
    );
    return text.replace(/\|/g, '\\|');
  }

  function table(node, ctx, env, ghost) {
    const rows = [];
    node.forEach((r) => rows.push(r));
    const { found, ghosts, sib } = env.fresh
      ? { found: [], ghosts: [], sib: null }
      : align(rows, ghost?.childSib);
    const aligns = [];
    rows[0].forEach((c) => aligns.push(c.attrs.align));
    const width = aligns.length;
    const oldAligns = [];
    sib?.kids[0]?.node.forEach((c) => oldAligns.push(c.attrs.align));
    const sameShape = oldAligns.length === width && oldAligns.every((x, i) => x === aligns[i]);
    const sample = found.find(Boolean)?.lines[0] ?? sib?.kids[0]?.lines[0];
    const pipes = sample ? splitRow(sample.t) : { head: '|', tail: '|' };

    const rowLine = (row, i) => {
      const entry = found[i];
      if (entry && entry.node.childCount === width) return place(entry.lines, entry.ctx, ctx)[0];
      const old = entry ?? ghosts[i];
      const segments = old ? splitRow(old.lines[0].t) : null;
      const oldCells = [];
      old?.node.forEach((c) => oldCells.push(c));
      const taken = new Set();
      const parts = [];
      row.forEach((c, _, k) => {
        let j = oldCells.length === row.childCount ? k : oldCells.findIndex((o, x) => !taken.has(x) && o.eq(c));
        const source = j >= 0 && oldCells[j]?.content.eq(c.content) ? segments?.cells[j] : undefined;
        if (source !== undefined) { taken.add(j); parts.push(source); return; }
        const text = cell(c, env);
        const length = oldCells.length === row.childCount ? segments?.cells[k]?.length ?? 0 : 0;
        parts.push((' ' + text + ' ').padEnd(length, ' '));
      });
      const head = segments?.head ?? pipes.head;
      let tail = segments?.tail ?? pipes.tail;
      let lead = head;
      if (width === 1 || !parts[0].trim()) lead ||= '|';
      if (width === 1 || !parts[parts.length - 1].trim()) tail ||= '|';
      let body = parts.join('|');
      if (!lead) body = body.replace(/^ +/, '');
      if (!tail) body = body.replace(/ +$/, '');
      return { p: ctx, t: lead + body + tail };
    };

    let delimiter;
    if (sameShape && ghost?.delim) delimiter = place([ghost.delim], ghost.ctx, ctx)[0];
    else {
      const dashes = { left: ':--', center: ':-:', right: '--:' };
      delimiter = { p: ctx, t: '|' + aligns.map((x) => ' ' + (dashes[x] ?? '---') + ' ').join('|') + '|' };
    }
    const lines = rows.map(rowLine);
    return [lines[0], delimiter, ...lines.slice(1)];
  }

  return { blocks };
}
