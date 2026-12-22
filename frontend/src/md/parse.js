// Markdown text -> ProseMirror doc, remembering each block's exact source lines.
//
// A source line is {p, t}: p is the prefix owned by the enclosing containers ("> ", list indentation), t the rest.
// p + t is always the original line.
import MarkdownIt from 'markdown-it';

const TASK = /^\[([ xX])\](?:[ \t]+|$)/;

function rawBlockRule(state, startLine, endLine, silent) {
  const start = state.bMarks[startLine] + state.tShift[startLine];
  if (state.sCount[startLine] - state.blkIndent >= 4) return false;
  const line = (n) => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]);
  const first = state.src.slice(start, state.eMarks[startLine]);
  let end = 0;
  let kind = '';

  if (startLine === 0 && state.level === 0 && start === 0 && /^---[ \t]*$/.test(first)) {
    for (let n = 1; n < endLine; n++) {
      if (/^(---|\.\.\.)[ \t]*$/.test(state.src.slice(state.bMarks[n], state.eMarks[n]))) { end = n + 1; kind = 'frontmatter'; break; }
    }
  } else if (first.startsWith('$$')) {
    if (/^\$\$.*\$\$[ \t]*$/.test(first) && first.trim().length > 3) { end = startLine + 1; kind = 'math'; }
    else {
      for (let n = startLine + 1; n < endLine; n++) {
        if (state.sCount[n] < state.blkIndent && line(n) !== '') break;
        if (/\$\$[ \t]*$/.test(line(n))) { end = n + 1; kind = 'math'; break; }
      }
    }
  } else if (/^\[\^[^\]\s]+\]:/.test(first)) {
    kind = 'footnote';
    end = startLine + 1;
    for (let n = startLine + 1; n < endLine; n++) {
      if (state.isEmpty(n)) continue;
      if (state.sCount[n] - state.blkIndent < 4) break;
      end = n + 1;
    }
  }
  if (!kind) return false;
  if (silent) return true;
  const token = state.push('raw_block', '', 0);
  token.map = [startLine, end];
  token.info = kind;
  state.line = end;
  return true;
}

// $inline math$: kept verbatim so underscores and stars inside are never read as emphasis
function mathInline(state, silent) {
  const { src, pos } = state;
  if (src[pos] !== '$') return false;
  const m = /^\$(?![\s$])((?:\\[\s\S]|[^$\\\n])*?[^\s$\\]|[^\s$\\])\$(?!\d)/.exec(src.slice(pos, pos + 500));
  if (!m) return false;
  if (!silent) state.push('math_inline', '', 0).content = m[0];
  state.pos += m[0].length;
  return true;
}

// Wrap a built-in inline rule to record the exact source it consumed
function record(md, name, note) {
  const rule = md.inline.ruler.__rules__.find((r) => r.name === name);
  const original = rule.fn;
  md.inline.ruler.at(name, (state, silent) => {
    const start = state.pos;
    const count = state.tokens.length;
    const spaces = name === 'newline' ? / *$/.exec(state.pending)[0].length : 0;
    if (!original(state, silent)) return false;
    if (!silent && state.tokens.length > count) note(state, start, count, spaces);
    return true;
  });
}

function createMarkdown() {
  const md = new MarkdownIt('default', { html: true, linkify: false, typographer: false });
  md.normalizeLink = (url) => url;
  md.block.ruler.before('table', 'raw_block', rawBlockRule, { alt: ['paragraph', 'reference', 'blockquote'] });
  md.inline.ruler.before('emphasis', 'math_inline', mathInline);
  const indentAfter = (state, from) => /^[ \t]*/.exec(state.src.slice(from, state.pos))[0];

  record(md, 'newline', (state, start, count, spaces) => {
    const token = state.tokens[state.tokens.length - 1];
    token.meta = { indent: indentAfter(state, start + 1), markup: ' '.repeat(Math.max(2, spaces)) };
  });
  record(md, 'escape', (state, start) => {
    const token = state.tokens[state.tokens.length - 1];
    if (token.type === 'hardbreak') token.meta = { indent: indentAfter(state, start + 2), markup: '\\' };
  });
  for (const name of ['backticks', 'html_inline']) {
    record(md, name, (state, start) => {
      const token = state.tokens[state.tokens.length - 1];
      if (token.type !== 'text') token.meta = { src: state.src.slice(start, state.pos) };
    });
  }
  for (const name of ['link', 'image', 'autolink']) {
    record(md, name, (state, start, count) => {
      const token = state.tokens.slice(count).find((t) => t.type === 'link_open' || t.type === 'image');
      if (!token) return;
      let suffix = '<>';
      if (name !== 'autolink') {
        const labelEnd = state.md.helpers.parseLinkLabel(state, name === 'image' ? start + 1 : start);
        suffix = state.src.slice(labelEnd + 1, state.pos);
      }
      token.meta = { suffix };
    });
  }

  md.core.ruler.before('inline', 'task', (state) => {
    const t = state.tokens;
    for (let i = 0; i + 2 < t.length; i++) {
      if (t[i].type !== 'list_item_open' || t[i + 1].type !== 'paragraph_open') continue;
      if (t[i + 1].map[0] !== t[i].map[0]) continue;
      const m = TASK.exec(t[i + 2].content);
      if (!m) continue;
      t[i + 2].content = t[i + 2].content.slice(m[0].length);
      t[i].meta = { task: m[1], length: m[0].length };
    }
  });
  return md;
}

export const markdown = createMarkdown();
export { TASK };

export const linkKey = (href, title) => JSON.stringify([href ?? '', title || '']);

function inlineNodes(schema, tokens, inTable) {
  const out = [];
  const marks = [];
  const push = (node) => out.push(node);
  const set = () => marks.reduce((s, m) => m.addToSet(s), []);
  const addText = (s, mark) => {
    if (!s) return;
    push(schema.text(s, mark ? mark.addToSet(set()) : set()));
  };
  const soft = (indent, mark) => push(schema.nodes.softBreak.create({ indent }, null, mark ? mark.addToSet(set()) : set()));
  // verbatim source that may span lines: newlines become softBreaks so they are written back
  const verbatim = (lines, mark) => lines.forEach((line, i) => {
    const indent = i ? /^[ \t]*/.exec(line)[0] : '';
    if (i) soft(indent, mark);
    addText(line.slice(indent.length), mark);
  });
  const open = (name, attrs) => marks.push(schema.marks[name].create(attrs));
  const close = (name) => {
    for (let i = marks.length - 1; i >= 0; i--) if (marks[i].type.name === name) { marks.splice(i, 1); return; }
  };

  for (const tk of tokens) {
    switch (tk.type) {
      case 'text':
      case 'text_special':
        addText(tk.content);
        break;
      case 'softbreak':
        soft(tk.meta?.indent ?? '');
        break;
      case 'hardbreak':
        push(schema.nodes.hardBreak.create({ markup: tk.meta?.markup ?? '\\', indent: tk.meta?.indent ?? '' }, null, set()));
        break;
      case 'code_inline': {
        const src = tk.meta?.src ?? '`' + tk.content + '`';
        const ticks = /^`+/.exec(src)[0].length;
        let inner = src.slice(ticks, -ticks);
        const pad = /^[ \n][\s\S]*[ \n]$/.test(inner) && /[^ \n]/.test(inner);
        if (pad) inner = inner.slice(1, -1);
        const mark = schema.marks.code.create({ ticks, pad });
        if (inner.includes('\n') && !/^\n|\n$/.test(inner)) verbatim(inner.split('\n'), mark);
        else addText(tk.content, mark);
        break;
      }
      case 'html_inline':
        if (inTable && /^<br\s*\/?>$/i.test(tk.content)) {
          push(schema.nodes.hardBreak.create({ markup: tk.content }, null, set()));
        } else verbatim((tk.meta?.src ?? tk.content).split('\n'), schema.marks.rawInline.create());
        break;
      case 'math_inline':
        addText(tk.content, schema.marks.rawInline.create());
        break;
      case 'em_open': open('italic', { markup: tk.markup }); break;
      case 'em_close': close('italic'); break;
      case 'strong_open': open('bold', { markup: tk.markup }); break;
      case 'strong_close': close('bold'); break;
      case 's_open': open('strike'); break;
      case 's_close': close('strike'); break;
      case 'link_open': {
        const href = tk.attrGet('href');
        const title = tk.attrGet('title');
        open('link', { href, title, suffix: tk.meta?.suffix ?? null, of: linkKey(href, title) });
        break;
      }
      case 'link_close': close('link'); break;
      case 'image': {
        const src = tk.attrGet('src');
        const title = tk.attrGet('title');
        push(schema.nodes.image.create(
          { src, title, alt: tk.content, suffix: tk.meta?.suffix ?? null, of: linkKey(src, title) }, null, set(),
        ));
        break;
      }
      default:
        addText(tk.content);
    }
  }
  return out;
}

export { inlineNodes };

const isBlank = (line) => !/\S/.test(line.t);

/** Parse `text` into {doc, refs, sib}; `map` receives the source entry of every block. */
export function parseDocument(schema, text, map) {
  const eof = text.endsWith('\n');
  const rows = text === '' ? [] : (eof ? text.slice(0, -1) : text).split('\n');
  const view = rows.map((t) => ({ p: '', t }));
  // lone CR / NUL would shift markdown-it's line numbers
  const src = rows.join('\n').replace(/\r|\0/g, ' ');
  const env = {};
  const tokens = markdown.parse(src, env);

  const make = (type, attrs, content) => {
    const node = schema.nodes[type].create(attrs, content);
    return node;
  };

  // index of the token closing tokens[i]
  const closing = (i) => {
    if (tokens[i].nesting !== 1) return i;
    let depth = 0;
    for (let j = i; j < tokens.length; j++) {
      depth += tokens[j].nesting;
      if (depth === 0) return j;
    }
    return tokens.length - 1;
  };

  // Parse the blocks in tokens[from, to) occupying lines [start, end); ctx is the container prefix.
  function container(from, to, start, end, ctx, emptyOk) {
    const kids = [];
    const sib = { kids, lead: [], tail: [], ctx };
    let cursor = start;
    const gapStart = [];
    const add = (node, s, e, extra = {}) => {
      const entry = { node, lines: view.slice(s, e), ctx, sib, index: kids.length, gap: [], before: [], next: null, prevType: null, nextType: null, ...extra };
      const gap = view.slice(cursor, s);
      const prev = kids[kids.length - 1];
      if (prev) {
        prev.gap = gap;
        entry.before = gap;
        prev.next = entry;
        prev.nextType = node.type.name;
        entry.prevType = prev.node.type.name;
      } else sib.lead = gap;
      kids.push(entry);
      map.set(node, entry);
      cursor = e;
    };
    // lines no token claims (reference definitions, over-deep nesting, ...) are kept as raw text
    const uncovered = (upto) => {
      let s = cursor;
      while (s < upto && isBlank(view[s])) s++;
      let e = upto;
      while (e > s && isBlank(view[e - 1])) e--;
      if (e <= s) return;
      const body = view.slice(s, e).map((l) => l.t).join('\n');
      const kind = /^ {0,3}\[[^\]]+\]:/.test(view[s].t) ? 'refdef' : 'other';
      add(make('rawBlock', { kind }, [schema.text(body)]), s, e);
    };

    for (let i = from; i < to; i++) {
      const tk = tokens[i];
      const j = closing(i);
      if (!tk.map) { i = j; continue; }
      const s = Math.max(tk.map[0], cursor);
      let e = Math.min(tk.map[1], end);
      while (e > s && isBlank(view[e - 1])) e--;
      if (e <= s) { i = j; continue; }
      uncovered(s);
      const built = block(i, j, s, e, ctx);
      if (built) add(built.node, s, e, built.extra);
      i = j;
    }
    uncovered(end);
    const last = kids[kids.length - 1];
    const tail = view.slice(cursor, end);
    if (last) { last.gap = tail; sib.tail = tail; }
    else if (!emptyOk) {
      const gapAll = view.slice(start, end);
      add(make('paragraph'), start, start);
      sib.lead = gapAll;
      sib.tail = [];
      kids[0].gap = [];
    }
    return sib;
  }

  function block(i, j, s, e, ctx) {
    const tk = tokens[i];
    switch (tk.type) {
      case 'paragraph_open':
        return { node: make('paragraph', null, inlineNodes(schema, tokens[i + 1].children)) };
      case 'heading_open': {
        const setext = tk.markup === '=' || tk.markup === '-';
        const attrs = { level: Number(tk.tag.slice(1)), setext };
        if (setext) attrs.underline = view[e - 1].t.trim();
        else attrs.closing = /[ \t]+#+[ \t]*$/.exec(view[s].t)?.[0].trimEnd() ?? '';
        return { node: make('heading', attrs, inlineNodes(schema, tokens[i + 1].children)) };
      }
      case 'fence': {
        const info = tk.info;
        const body = tk.content.replace(/\n$/, '');
        const node = make('codeBlock', {
          info, language: info.trim().split(/\s+/)[0] || null, fence: tk.markup, indent: /^ {0,3}/.exec(view[s].t)[0],
        }, body ? [schema.text(body)] : []);
        return { node };
      }
      case 'code_block': {
        const body = tk.content.replace(/\n+$/, '');
        return { node: make('codeBlock', { fence: null, info: '', language: null }, body ? [schema.text(body)] : []) };
      }
      case 'hr':
        return { node: make('horizontalRule', { markup: view[s].t.trim() }) };
      case 'html_block':
      case 'raw_block': {
        const body = view.slice(s, e).map((l) => l.t).join('\n');
        return { node: make('rawBlock', { kind: tk.type === 'html_block' ? 'html' : tk.info }, [schema.text(body)]) };
      }
      case 'blockquote_open': {
        const saved = view.slice(s, e);
        const inner = ctx + '> ';
        for (let n = s; n < e; n++) {
          const m = /^ {0,3}>[ \t]?/.exec(view[n].t);
          if (m) view[n] = { p: view[n].p + m[0], t: view[n].t.slice(m[0].length) };
        }
        const sib = container(i + 1, j, s, e, inner);
        for (let n = s; n < e; n++) view[n] = saved[n - s];
        return { node: make('blockquote', null, sib.kids.map((k) => k.node)), extra: { childSib: sib } };
      }
      case 'bullet_list_open':
      case 'ordered_list_open': {
        const sib = { kids: [], lead: [], tail: [], ctx };
        let loose = false;
        let cursor = s;
        const items = [];
        for (let k = i + 1; k < j; k++) {
          const close = closing(k);
          const item = tokens[k];
          const is = Math.max(item.map[0], cursor);
          let ie = Math.min(item.map[1], e);
          while (ie > is + 1 && isBlank(view[ie - 1])) ie--;
          for (let q = k + 1; q < close; q++) {
            if (tokens[q].type === 'paragraph_open' && tokens[q].level === item.level + 1 && !tokens[q].hidden) loose = true;
          }
          const built = listItem(k, close, is, ie, ctx);
          const prev = items[items.length - 1];
          const entry = { node: built.node, lines: view.slice(is, ie), ctx, sib, index: items.length, gap: [], before: [], next: null, prevType: null, nextType: null, childSib: built.childSib };
          if (prev) {
            prev.gap = view.slice(cursor, is);
            entry.before = prev.gap;
            prev.next = entry;
            prev.nextType = 'listItem';
            entry.prevType = 'listItem';
          }
          items.push(entry);
          map.set(built.node, entry);
          cursor = ie;
          k = close;
        }
        sib.kids = items;
        const content = items.map((x) => x.node);
        const ordered = tk.type === 'ordered_list_open';
        const node = ordered
          ? make('orderedList', { start: Number(tk.attrGet('start') ?? 1), delim: tk.markup, tight: !loose }, content)
          : make('bulletList', { bullet: tk.markup, tight: !loose }, content);
        return { node, extra: { childSib: sib } };
      }
      case 'table_open':
        return table(i, j, s, e, ctx);
      default: {
        const body = view.slice(s, e).map((l) => l.t).join('\n');
        return { node: make('rawBlock', { kind: 'other' }, [schema.text(body)]) };
      }
    }
  }

  function listItem(i, j, s, e, ctx) {
    const tk = tokens[i];
    const saved = view.slice(s, e);
    const first = view[s];
    const m = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]*)/.exec(first.t) ?? ['', '', '', ''];
    const [, lead, marker] = m;
    let pad = m[3];
    const after = first.t.slice(m[0].length);
    if (after && pad.length > 4) pad = pad[0];
    const width = lead.length + marker.length + (after ? pad.length || 1 : 1);
    const inner = ctx + ' '.repeat(width);
    let body = first.t.slice(lead.length + marker.length + pad.length);
    const task = tk.meta?.task;
    if (task !== undefined) body = body.slice(tk.meta.length);
    view[s] = { p: inner, t: body };
    for (let n = s + 1; n < e; n++) {
      const { p, t } = view[n];
      let cut = 0;
      for (let col = 0; cut < t.length && col < width && (t[cut] === ' ' || t[cut] === '\t'); cut++) {
        col += t[cut] === '\t' ? 4 - (col % 4) : 1;
      }
      view[n] = { p: p + t.slice(0, cut), t: t.slice(cut) };
    }
    const sib = container(i + 1, j, s, e, inner);
    for (let n = s; n < e; n++) view[n] = saved[n - s];
    const node = make('listItem', {
      checked: task === undefined ? null : task !== ' ',
      box: task === 'X' ? 'X' : 'x',
      num: /\d/.test(marker) ? parseInt(marker, 10) : null,
      lead,
      pad: after ? pad : ' ',
    }, sib.kids.map((k) => k.node));
    return { node, childSib: sib };
  }

  function table(i, j, s, e, ctx) {
    const rowTokens = [];
    for (let k = i + 1; k < j; k++) {
      if (tokens[k].type !== 'tr_open') continue;
      const close = closing(k);
      const cells = [];
      for (let c = k + 1; c < close; c++) {
        if (tokens[c].type === 'th_open' || tokens[c].type === 'td_open') cells.push({ open: tokens[c], inline: tokens[c + 1] });
      }
      rowTokens.push({ line: tokens[k].map[0], cells });
      k = close;
    }
    const width = rowTokens[0]?.cells.length ?? 0;
    // markdown-it silently drops surplus cells; keep such a table as text so nothing is lost
    const lossy = rowTokens.some((r) => splitRow(view[r.line].t).cells.slice(width).some((c) => c.trim()));
    if (lossy || !width) {
      const body = view.slice(s, e).map((l) => l.t).join('\n');
      return { node: make('rawBlock', { kind: 'other' }, [schema.text(body)]) };
    }
    const sib = { kids: [], lead: [], tail: [], ctx };
    const rows = rowTokens.map((r, index) => {
      const cells = r.cells.map(({ open, inline }) => {
        const align = /text-align:(\w+)/.exec(open.attrGet('style') ?? '')?.[1] ?? null;
        const paragraph = make('paragraph', null, inlineNodes(schema, inline.children, true));
        return make(open.type === 'th_open' ? 'tableHeader' : 'tableCell', { align }, [paragraph]);
      });
      const node = make('tableRow', null, cells);
      const entry = { node, lines: [view[r.line]], ctx, sib, index, gap: [], before: [], next: null, prevType: null, nextType: null };
      map.set(node, entry);
      return entry;
    });
    sib.kids = rows;
    return { node: make('table', null, rows.map((r) => r.node)), extra: { childSib: sib, delim: view[s + 1] } };
  }

  const sib = container(0, tokens.length, 0, rows.length, '');
  sib.eof = eof;
  sib.blank = !/\S/.test(text);
  const doc = schema.nodes.doc.create(null, sib.kids.map((k) => k.node));
  return { doc, sib, refs: env.references };
}

// "| a | b |" -> {head: "|", cells: [" a ", " b "], tail: "|"}
export function splitRow(line) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '|' && line[i - 1] !== '\\') {
      parts.push(line.slice(from, i));
      from = i + 1;
    }
  }
  parts.push(line.slice(from));
  let head = '';
  let tail = '';
  if (parts.length > 1 && !parts[0].trim()) head = parts.shift() + '|';
  if (parts.length > 1 && !parts[parts.length - 1].trim()) tail = '|' + parts.pop();
  return { head, cells: parts, tail };
}
