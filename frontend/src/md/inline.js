// Inline ProseMirror content -> Markdown, plus the semantic comparison used to check the result.
import { linkKey, markdown, inlineNodes } from './parse.js';

const EMPHASIS = new Set(['bold', 'italic', 'strike']);
const RANK = { link: 0, bold: 1, italic: 2, strike: 3, rawInline: 4, code: 9 };
const ALNUM = /[\p{L}\p{N}]/u;
// "word**: x**" is not emphasis in Markdown: punctuation at the edge of a mid-word span moves outside it
const LEADING = /^(?:[.,:;!?'"()\-–—/…]+[ \t]*)+/;
const TRAILING = /(?:[ \t]*[.,:;!?'"(\-–—/…]+)+$/;

function escapeText(s, mode, before, after) {
  if (mode === 0) return s;
  if (mode === 2) return s.replace(/[\\`*_[\]<>&~$]/g, '\\$&');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const prev = i ? s[i - 1] : before;
    const next = i + 1 < s.length ? s[i + 1] : after;
    let esc = false;
    if (c === '\\') esc = !next || /[!-/:-@[-`{-~\n]/.test(next);
    else if (c === '`') esc = true;
    else if (c === '*') esc = !(/\s/.test(prev || ' ') && /\s/.test(next || ' '));
    else if (c === '_') esc = !(ALNUM.test(prev || '') && ALNUM.test(next || ''));
    else if (c === '~') esc = prev === '~' || next === '~';
    else if (c === '[') esc = /\](\(|\[|:)/.test(s.slice(i));
    else if (c === '<') esc = /[A-Za-z/!?]/.test(next || '');
    else if (c === '&') esc = /^&(#\d+|#x[\da-f]+|\w+);/i.test(s.slice(i));
    else if (c === '$') esc = s.indexOf('$', i + 1) > -1;
    out += esc ? '\\' + c : c;
  }
  return out;
}

// text that would start a heading, quote, list, rule... when it begins a line
function escapeLineStart(s) {
  return s
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^([-+])(?=\s|$)/, '\\$1')
    .replace(/^(>|~~~|=+\s*$|-{2,}|:?-+:?\s*\|)/, '\\$&')
    .replace(/^\|/, '\\|');
}

function codeSpan(text, attrs) {
  const runs = new Set(text.match(/`+/g)?.map((r) => r.length));
  let n = attrs.ticks || 1;
  if (runs.has(n)) for (n = 1; runs.has(n); n++);
  const pad = attrs.pad || /^`|`$/.test(text) || (/^ [\s\S]* $/.test(text) && /[^ ]/.test(text));
  const ticks = '`'.repeat(n);
  return ticks + (pad ? ' ' : '') + text + (pad ? ' ' : '') + ticks;
}

/**
 * @param {import('@tiptap/pm/model').Node} block a textblock
 * @param {{mode: 0|1|2, plainLinks?: boolean, oneLine?: boolean, table?: boolean}} opts
 */
export function inlineMarkdown(block, opts) {
  const { mode, plainLinks, oneLine, table } = opts;
  const nodes = [];
  block.forEach((n) => nodes.push(n));
  // breaks at either end (and doubled soft breaks) cannot be written
  const isBreak = (n) => n && (n.type.name === 'softBreak' || n.type.name === 'hardBreak');
  while (isBreak(nodes[0])) nodes.shift();
  while (isBreak(nodes[nodes.length - 1])) nodes.pop();
  for (let i = nodes.length - 1; i > 0; i--) if (isBreak(nodes[i]) && isBreak(nodes[i - 1])) nodes.splice(i, 1);

  let out = '';
  const stack = [];
  const delimiters = [];
  const lineStart = () => out === '' || out.endsWith('\n');
  // emphasis delimiters may not touch whitespace on the inside
  const closeTo = (depth, following) => {
    while (stack.length > depth) {
      const mark = stack.pop();
      const name = mark.type.name;
      let end = delimiters.pop();
      if (name === 'link') end = linkEnd(mark, plainLinks);
      if (EMPHASIS.has(name)) {
        let outside = /[ \t\n]*$/.exec(out)[0];
        out = out.slice(0, out.length - outside.length);
        if (!outside && ALNUM.test(following)) {
          outside = TRAILING.exec(out)?.[0] ?? '';
          out = out.slice(0, out.length - outside.length);
        }
        out += end + outside;
      } else out += end;
    }
  };

  const autolink = (i, mark) => {
    if (plainLinks || mark.attrs.suffix !== '<>') return false;
    const n = nodes[i];
    return n.isText && (mark.attrs.href === n.text || mark.attrs.href === 'mailto:' + n.text)
      && !(nodes[i + 1] && mark.isInSet(nodes[i + 1].marks)) && !(nodes[i - 1] && mark.isInSet(nodes[i - 1].marks));
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const code = node.marks.find((m) => m.type.name === 'code');
    const raw = node.marks.some((m) => m.type.name === 'rawInline');
    let marks = node.marks.filter((m) => m.type.name !== 'code' && m.type.name !== 'rawInline');
    const link = marks.find((m) => m.type.name === 'link');
    const auto = link && autolink(i, link);
    if (auto) marks = marks.filter((m) => m !== link);

    let keep = 0;
    while (keep < stack.length && stack[keep].isInSet(marks)) keep++;
    // what will follow the closing delimiters: a letter only if plain text comes next
    const bare = node.isText && !code && marks.every((m) => m.isInSet(stack.slice(0, keep)));
    closeTo(keep, bare ? node.text[0] : '');
    const extent = (m) => {
      let j = i;
      while (j < nodes.length && m.isInSet(nodes[j].marks)) j++;
      return j;
    };
    const opening = marks.filter((m) => !m.isInSet(stack))
      .sort((a, b) => extent(b) - extent(a) || RANK[a.type.name] - RANK[b.type.name]);

    // whitespace before an opening delimiter goes outside it
    let text = node.isText ? node.text : null;
    let space = '';
    if (text !== null && !code && !raw) {
      if (opening.some((m) => EMPHASIS.has(m.type.name))) {
        space = /^[ \t]*/.exec(text)[0];
        if (!space && ALNUM.test(out.slice(-1))) space = LEADING.exec(text)?.[0] ?? '';
        text = text.slice(space.length);
      }
    }
    out += space;
    if (text === '') continue;
    for (const m of opening) {
      const name = m.type.name;
      let delimiter = name === 'strike' ? '~~' : name === 'link' ? '[' : m.attrs.markup;
      // underscores do not work inside a word
      if (delimiter[0] === '_') {
        const end = nodes[extent(m)];
        if (ALNUM.test(out.slice(-1)) || (end?.isText && ALNUM.test(end.text[0]))) delimiter = delimiter.replace(/_/g, '*');
      }
      out += delimiter;
      stack.push(m);
      delimiters.push(delimiter);
    }

    const type = node.type.name;
    if (type === 'softBreak') {
      out = out.replace(/[ \t]+$/, '');
      out += oneLine ? ' ' : '\n' + node.attrs.indent;
    } else if (type === 'hardBreak') {
      const { markup, indent } = node.attrs;
      out = out.replace(/[ \t]+$/, '');
      if (table || oneLine) out += markup.startsWith('<') ? markup : '<br>';
      else out += (markup.startsWith('<') ? '\\' : markup) + '\n' + indent;
    } else if (type === 'image') {
      out += '![' + (node.attrs.alt ?? '') + ']' + target(node.attrs.src, node.attrs, plainLinks);
    } else if (!node.isText) {
      out += node.textContent;
    } else if (code) {
      // neighbouring text nodes (and soft breaks) under the same code mark form one span
      let body = text;
      while (nodes[i + 1] && code.isInSet(nodes[i + 1].marks) && sameMarks(nodes[i + 1], node)) {
        const next = nodes[++i];
        body += next.isText ? next.text : '\n' + (next.attrs.indent ?? '');
      }
      out += codeSpan(body, code.attrs);
    } else if (auto) {
      out += '<' + text + '>';
    } else if (raw) {
      out += text;
    } else {
      const next = nodes[i + 1];
      // leading blanks on a line are dropped by Markdown, and would hide a "- " from the escaping
      const atStart = lineStart() || /\n[ \t]*$/.test(out);
      let s = escapeText(atStart ? text.replace(/^[ \t]+/, '') : text, mode, out.slice(-1), next?.isText ? next.text[0] : ' ');
      if (mode && atStart) s = escapeLineStart(s);
      out += s;
    }
  }
  closeTo(0, '');
  // a non-breaking space at either end would be trimmed away unless written as an entity
  return out.replace(/[ \t]+$/, '').replace(/^\u00a0+|\u00a0+$/g, (s) => '&nbsp;'.repeat(s.length));
}

const sameMarks = (a, b) => a.marks.length === b.marks.length && a.marks.every((m) => m.isInSet(b.marks));

// the "(url "title")" or "[ref]" part of a link or image
function target(href, attrs, plain) {
  const title = attrs.title || '';
  if (!plain && attrs.suffix !== null && attrs.suffix !== '<>' && attrs.of === linkKey(href, title)) return attrs.suffix;
  let url = String(href ?? '');
  if (/[\s<>]/.test(url) || !balanced(url)) url = '<' + url.replace(/\n/g, '%0A').replace(/[<>]/g, '\\$&') + '>';
  return '(' + url + (title ? ' "' + title.replace(/["\\]/g, '\\$&') + '"' : '') + ')';
}

const linkEnd = (mark, plain) => ']' + target(mark.attrs.href, mark.attrs, plain);

function balanced(url) {
  let depth = 0;
  for (const c of url) {
    if (c === '(') depth++;
    else if (c === ')' && --depth < 0) return false;
  }
  return depth === 0;
}

// ---- meaning-only comparison (ignores how things were written) ----

function inlineSignature(fragment) {
  const chars = [];
  const push = (kind, marks) => chars.push([kind, marks]);
  fragment.forEach((n) => {
    const marks = n.marks.map((m) => (m.type.name === 'link' ? 'link ' + m.attrs.href + ' ' + (m.attrs.title || '') : m.type.name)).sort().join(',');
    if (n.isText) {
      const literal = n.marks.some((m) => m.type.name === 'code' || m.type.name === 'rawInline');
      for (const c of n.text) push(c, !literal && /\s/.test(c) ? '' : marks);
    } else if (n.type.name === 'softBreak') push('\n', '');
    else if (n.type.name === 'hardBreak') push('\u0001', '');
    else push(JSON.stringify([n.type.name, n.attrs.src, n.attrs.alt, n.attrs.title || '']), marks);
  });
  const gap = (c) => c && (c[0] === ' ' || c[0] === '\t' || c[0] === '\n' || c[0] === '\u0001');
  const out = [];
  for (const c of chars) {
    if (gap(c)) {
      if (!out.length) continue;
      const last = out[out.length - 1][0];
      if (c[0] === ' ' || c[0] === '\t') { if (last === '\n' || last === '\u0001') continue; }
      else {
        while (out.length && (out[out.length - 1][0] === ' ' || out[out.length - 1][0] === '\t')) out.pop();
        if (!out.length || out[out.length - 1][0] === '\n' || out[out.length - 1][0] === '\u0001') continue;
      }
    }
    out.push(c);
  }
  while (gap(out[out.length - 1])) out.pop();
  return JSON.stringify(out);
}

/** A string that is equal for two nodes exactly when they mean the same Markdown. */
export function signature(node) {
  const a = node.attrs;
  const name = node.type.name;
  if (name === 'paragraph' || name === 'heading') return name + (a.level ?? '') + inlineSignature(node.content);
  if (name === 'codeBlock') return 'code ' + (a.language || '') + ' ' + JSON.stringify(node.textContent);
  if (name === 'rawBlock') return 'raw ' + JSON.stringify(node.textContent.replace(/\s+$/, ''));
  if (name === 'image') return name + a.src;
  const head = {
    bulletList: () => 'ul ' + a.tight,
    orderedList: () => 'ol ' + a.start + ' ' + a.tight,
    listItem: () => 'li ' + a.checked,
    tableCell: () => 'td ' + a.align,
    tableHeader: () => 'th ' + a.align,
  }[name]?.() ?? name;
  const kids = [];
  node.forEach((c) => {
    if (c.type.name === 'paragraph' && c.childCount === 0 && name !== 'tableCell' && name !== 'tableHeader') return;
    kids.push(signature(c));
  });
  return head + '(' + kids.join(';') + ')';
}

export const equivalent = (a, b) => signature(a) === signature(b);

const ATTEMPTS = [{ mode: 0 }, { mode: 1 }, { mode: 2 }, { mode: 1, plainLinks: true }, { mode: 2, plainLinks: true }];

/** Write with the least escaping that still reads back as the same content. */
export function firstFaithful(write, reads) {
  for (const attempt of ATTEMPTS) {
    const text = write(attempt);
    if (reads(text, attempt)) return text;
  }
  return write(ATTEMPTS[1]);
}

export function parseInline(schema, text, refs, table) {
  const env = { references: refs };
  const [token] = markdown.parseInline(text, env);
  return inlineNodes(schema, token.children, table);
}
