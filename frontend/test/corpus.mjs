// READ-ONLY round-trip sweep over every .md under a folder:  node test/corpus.mjs [folder] [--show N]
// (a) parse -> serialize is identical  (b) editing one paragraph changes only its lines
// (c) regenerating every block from scratch means the same thing
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { cpus } from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { performance } from 'node:perf_hooks';
import { getSchema } from '../src/md/schema.js';
import { createEngine, equivalent } from '../src/md/engine.js';

const clip = (s) => JSON.stringify(s === undefined ? '<end>' : s.length > 60 ? s.slice(0, 57) + '...' : s);

function firstDiff(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  let i = 0;
  while (i < x.length && x[i] === y[i]) i++;
  return `line ${i + 1}: ${clip(x[i])} -> ${clip(y[i])}`;
}

// where two docs first differ in meaning
function docDiff(a, b, path = '') {
  for (let i = 0; i < Math.max(a.childCount, b.childCount); i++) {
    const x = a.maybeChild(i);
    const y = b.maybeChild(i);
    if (x && y && equivalent(x, y)) continue;
    const here = `${path}${i}:${x?.type.name}/${y?.type.name} `;
    if (x && y && x.type === y.type && !x.isTextblock && x.childCount) return docDiff(x, y, here);
    return `${here}${clip(x?.textContent)} -> ${clip(y?.textContent)}`;
  }
  return `${path}attributes or empty blocks: ${JSON.stringify(a.attrs)} -> ${JSON.stringify(b.attrs)}`;
}

function checkFile(engine, path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const result = { path, size: text.length, fails: [] };
  const fail = (test, detail) => result.fails.push({ test, detail });
  try {
    let t = performance.now();
    const { doc } = engine.parse(text);
    const out = engine.serialize(doc);
    result.ms = performance.now() - t;
    if (out !== text) fail('a', firstDiff(text, out));
    if (doc.childCount === 1 && doc.firstChild.type.name === 'rawBlock' && doc.firstChild.attrs.kind === 'other') result.raw = true;

    const paragraphs = [];
    doc.descendants((node, pos) => {
      if (node.type.name === 'paragraph' && node.childCount) paragraphs.push({ node, pos });
    });
    if (paragraphs.length) {
      const { node, pos } = paragraphs[paragraphs.length >> 1];
      const $pos = doc.resolve(pos);
      const inCell = /^table(Cell|Header)$/.test($pos.parent.type.name);
      const source = engine.sourceLines(inCell ? $pos.node($pos.depth - 1) : node);
      const state = EditorState.create({ doc });
      const edited = state.tr.insertText(' zzword', pos + node.nodeSize - 1).doc;
      t = performance.now();
      const after = engine.serialize(edited);
      result.editMs = performance.now() - t;
      const x = text.split('\n');
      const y = after.split('\n');
      const changed = [];
      for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) changed.push(i);
      const inside = source && changed.length && x.length === y.length
        && source.some((_, k) => {
          const o = changed[0] - k;
          return o >= 0 && changed.every((i) => i < o + source.length) && source.every((line, n) => x[o + n]?.endsWith(line));
        });
      if (!inside) fail('b-lines', firstDiff(text, after));
      const again = engine.parse(after).doc;
      if (!equivalent(again, edited)) fail('b-reparse', docDiff(edited, again));
    }

    const fresh = engine.serialize(doc, { fresh: true });
    const again = engine.parse(fresh).doc;
    if (!equivalent(again, doc)) fail('c', docDiff(doc, again));
  } catch (error) {
    fail('crash', String(error.stack).split('\n').slice(0, 4).join(' | ').slice(0, 300));
  }
  return result;
}

const { EditorState } = await import('@tiptap/pm/state');

if (!isMainThread) {
  const engine = createEngine(getSchema());
  parentPort.on('message', (path) => parentPort.postMessage(checkFile(engine, path)));
} else {
  const args = process.argv.slice(2);
  const showAt = args.indexOf('--show');
  const show = showAt < 0 ? 15 : Number(args.splice(showAt, 2)[1]);
  const root = args[0] ?? process.env.MEADOW_CORPUS;
  if (!root) { console.error('usage: corpus.mjs <folder> (or set MEADOW_CORPUS)'); process.exit(2); }
  const files = [];
  const walk = (dir) => {
    let list;
    try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of list) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== '.git' && entry.name !== 'node_modules' && !/^secrets$/i.test(entry.name)) walk(path);
      } else if (/\.md$/i.test(entry.name)) {
        let size = 0;
        try { size = statSync(path).size; } catch { /* unreadable: the worker reports it */ }
        files.push({ path, size });
      }
    }
  };
  walk(root);
  files.sort((a, b) => b.size - a.size);

  const started = performance.now();
  const results = [];
  const threads = Math.max(1, Math.floor(cpus().length / 2));
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(threads, files.length) }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url));
    const feed = () => (next < files.length ? worker.postMessage(files[next++].path) : worker.terminate().then(resolve));
    worker.on('message', (r) => { results.push(r); feed(); });
    worker.on('error', reject);
    feed();
  })));

  console.log(`${results.length} files, ${(files.reduce((n, f) => n + f.size, 0) / 1e6).toFixed(1)} MB, ${threads} threads, ${((performance.now() - started) / 1000).toFixed(1)} s`);
  const slowest = (key) => results.reduce((a, b) => ((b[key] ?? 0) > (a[key] ?? 0) ? b : a), {});
  const big = slowest('size');
  console.log(`largest file ${(big.size / 1024).toFixed(0)} KB: parse+serialize ${big.ms?.toFixed(0)} ms, serialize after edit ${big.editMs?.toFixed(1)} ms`);
  console.log(`worst parse+serialize ${slowest('ms').ms?.toFixed(0)} ms, worst serialize after edit ${slowest('editMs').editMs?.toFixed(0)} ms, whole-file raw fallbacks ${results.filter((r) => r.raw).length}`);
  let bad = 0;
  for (const test of ['crash', 'a', 'b-lines', 'b-reparse', 'c']) {
    const failed = results.flatMap((r) => r.fails.filter((f) => f.test === test).map((f) => [r.path, f.detail]));
    bad += failed.length;
    console.log(`\n[${test}] ${failed.length} failed`);
    for (const [path, detail] of failed.sort().slice(0, show)) console.log(`  ${relative(root, path)}\n    ${detail}`);
  }
  process.exitCode = bad ? 1 : 0;
}
