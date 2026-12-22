// Quick check of changed files: gofmt, JS syntax, a secrets grep, and the tests they touch.
//   node scripts/precheck.mjs             staged files (the pre-commit hook)
//   node scripts/precheck.mjs --working   staged + unstaged + untracked
// Files are checked as they are on disk. Put `precheck:allow` on a line to exempt it from the secrets grep.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { promisify } from 'node:util';

const exec = promisify(execFile);
process.chdir(execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim());

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 << 20 });
const names = (...args) => git(...args, '-z').split('\0').filter(Boolean);
const isGo = (f) => f.endsWith('.go');
const isJs = (f) => /\.(js|mjs|cjs)$/.test(f);

async function run(label, cmd, args) {
  try {
    const { stdout } = await exec(cmd, args, { maxBuffer: 64 << 20, timeout: 55_000 });
    return { label, ok: true, out: stdout };
  } catch (e) {
    const why = e.killed ? 'timed out after 55 s\n' : '';
    return { label, ok: false, out: why + `${e.stdout ?? ''}${e.stderr ?? ''}` || e.message };
  }
}

async function gofmt(files) {
  if (!files.length) return { label: 'gofmt', ok: true };
  const r = await run('gofmt', 'gofmt', ['-l', ...files]);
  if (r.ok && r.out.trim()) return { label: 'gofmt', ok: false, out: `needs gofmt -w:\n${r.out}` };
  return r;
}

async function syntax(files) {
  const results = await Promise.all(files.map((f) => run(`node --check ${f}`, process.execPath, ['--check', f])));
  return results.find((r) => !r.ok) ?? { label: 'js syntax', ok: true };
}

const RULES = [
  ['private key header', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['cloud access key id', /(AKIA|ASIA)[0-9A-Z]{16}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/],
  ['Slack token', /xox[baprs]-[A-Za-z0-9-]{10,}/],
  ['API key', /(sk|rk)_(live|test)_[A-Za-z0-9]{16,}|sk-[A-Za-z0-9_-]{32,}/],
  ['JWT', /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['hard-coded credential', /(api[_-]?key|secret|token|passw(or)?d|private[_-]?key)\w*["']?\s*[:=]\s*["'][A-Za-z0-9/+_=.-]{20,}["']/i],
];

// Reports file:line and the rule, never the matched text.
function secrets(files, working) {
  const hits = [];
  const scan = (file, line, text) => {
    if (text.includes('precheck:allow')) return;
    for (const [name, re] of RULES) if (re.test(text)) hits.push(`${file}:${line}: possible secret (${name})`);
  };
  const tracked = new Set(working ? names('ls-files') : []);
  const whole = working ? files.filter((f) => !tracked.has(f)) : [];
  for (const f of whole) {
    if (f.endsWith('package-lock.json')) continue;
    const text = readFileSync(f, 'utf8');
    if (!text.includes('\0')) text.split('\n').forEach((l, i) => scan(f, i + 1, l));
  }
  const range = working ? (git('rev-list', '--all', '-n1').trim() ? ['HEAD'] : []) : ['--cached'];
  let file = '';
  let line = 0;
  for (const l of git('diff', ...range, '-U0', '--no-color', '--', '.', ':!*package-lock.json').split('\n')) {
    if (l.startsWith('+++ ')) file = l.slice(6);
    else if (l.startsWith('@@')) line = Number(/\+(\d+)/.exec(l)[1]);
    else if (l.startsWith('+')) scan(file, line++, l.slice(1));
  }
  return { label: 'secrets', ok: !hits.length, out: hits.join('\n') };
}

const mode = process.argv[2];
const started = Date.now();
let checks;
{
  const working = mode === '--working';
  const changed = working
    ? [...new Set([...names('diff', '--cached', '--name-only'), ...names('diff', '--name-only'), ...names('ls-files', '--others', '--exclude-standard')])]
    : names('diff', '--cached', '--name-only');
  const present = changed.filter((f) => existsSync(f));
  const goChanged = changed.some((f) => isGo(f) || f === 'go.mod' || f === 'go.sum');
  const engineChanged = changed.some((f) => /^frontend\/(src\/md\/|test\/[^/]+$|package(-lock)?\.json$)/.test(f));
  checks = [gofmt(present.filter(isGo)), syntax(present.filter(isJs)), secrets(present, working)];
  if (goChanged) checks.push(run('go vet', 'go', ['vet', './...']), run('go test', 'go', ['test', './...']));
  if (engineChanged) checks.push(run('engine tests', process.execPath, ['--test', 'frontend/test/*.test.js']));
}

const results = await Promise.all(checks);
const failed = results.filter((r) => !r.ok);
for (const r of failed) console.error(`precheck: FAIL ${r.label}\n${(r.out ?? '').trim().split('\n').slice(-30).join('\n')}`);
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`precheck: ${failed.length ? 'BLOCKED' : 'ok'} (${secs}s, ${results.map((r) => r.label).join(', ')})`);
process.exitCode = failed.length ? 1 : 0;
