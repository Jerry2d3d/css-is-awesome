/**
 * gremlin-results-reporter — the test results file (Gremlin Forge story 43.2.1)
 *
 * A Playwright reporter that leaves one short, fixed file after every run:
 *
 *   <project root>/.gremlin-forge/e2e/summary.json   (shape 1)
 *
 * beside Playwright's own `json` report. The shape is written down in Gremlin
 * Forge's `core/e2e/summary.cjs`; this file is the one that writes it. It uses
 * only Node's own modules, makes no model call and costs no tokens. It changes
 * nothing about how the tests run, and the HTML report stays.
 *
 * THE PROJECT OWNS THIS FILE. It is copied into the project, kept wherever the
 * project keeps its specs (Forge's default: `e2e/`), and it never needs Forge
 * to be installed. It does not assume its own folder: everything it writes is
 * relative to the PROJECT ROOT — the folder of the Playwright config, or the
 * `projectRoot` option, resolved against that folder.
 *
 *   reporter: [
 *     ['html', { open: 'never' }], ['list'],
 *     ['json', { outputFile: '.gremlin-forge/e2e/report.json' }],
 *     ['./e2e/gremlin-results-reporter.cjs', {
 *        snapshotPathTemplate: '<the same template the config uses for screenshots>',
 *        // optional: project, projectRoot, start, scrub
 *     }],
 *   ]
 *
 * Options (all optional; relative paths are taken from the config's folder):
 *   projectRoot           the project root, when it is not the config's folder
 *   project               the project's name (default: package.json name at the root)
 *   snapshotPathTemplate  the screenshot path template the config uses; Playwright's
 *                         own default when not given. Used only to find the committed
 *                         baseline of a screenshot that passed.
 *   start                 one start of a run made of several (also GREMLIN_E2E_START):
 *                         written to .gremlin-forge/e2e/starts/<start>/summary.json
 *   scrub                 a module exporting scrubForOutside (Forge's
 *                         core/log/scrub-outside.cjs); this file's own small copy
 *                         of the same rules is used when it is not given
 *
 * What it reads besides Playwright's results: the commit, from the project's
 * `.git` files (it starts no program). Whether the tree is dirty cannot be told
 * that way, so it is "not known" unless the one who started the run says it in
 * GREMLIN_E2E_DIRTY (yes|no), with the commit in GREMLIN_E2E_COMMIT.
 *
 * A run cut short (end status interrupted or timedout) writes nothing; the last
 * summary stays as it was.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const SHAPE = 1;
const ERROR_CAP = 300;
const NO_VISUAL = 'no visual tests';
const DEFAULT_TEMPLATE = '{snapshotDir}/{testFileDir}/{testFileName}-snapshots/{arg}{-projectName}{-snapshotSuffix}{ext}';
const START_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
// toHaveScreenshot's step title, category `expect`: Playwright 1.65 writes `Expect "toHaveScreenshot(name.png)"`
// (read from a real run 2026-11-27); older ones `expect.toHaveScreenshot(name.png)`. `soft `/`not `/`poll ` may come first.
const SCREENSHOT_STEP = /^(?:Expect\s+"(?=.*"$)|expect\.)?(?:(?:poll|soft|not) )*toHaveScreenshot(?:\((.*)\))?"?$/;

// ─── the built-in scrub (used only when Forge's shared one is not given) ─────
//
// The block below is Gremlin Forge's shared outside scrub, written into this
// file by Forge's `scripts/build-e2e-reporter.cjs` (`npm run build:e2e-reporter`)
// from `core/log/scrub-outside.cjs` and the parts of `core/log/project-log.cjs`
// it runs. It is a copy only because this file must work without Forge.
//
// What is guaranteed, and how: Forge's test `tests/test-e2e-summary.cjs` runs
// the generator in memory and fails if this block differs from what it would
// write by one byte (line endings read as `\n`). So in Forge's own tree the
// block is the shared scrub's code as it is now. A copy already taken into
// another project is NOT updated by that check: it stays the code of the day it
// was copied, until the project copies the file again.
//
// The by-value step (scrubSecrets) takes out the value of every secret-named
// variable of THIS process — Playwright's main process, where the reporter
// runs: a name holding KEY, TOKEN, SECRET, PASSWORD, PASSWD, PWD, CREDENTIAL,
// AUTH, PRIVATE, URI, DSN or CONN (any case), a value of 8 characters or more.
// Known limits: a secret set only inside a worker (in a spec file or a fixture)
// is not in this process's env and is not taken out by value; and the NAME of a
// variable whose value was taken out is written, as `[redacted:NAME]` (names are
// not secrets — the shared scrub has always done this).

// ─── BEGIN GENERATED: the shared outside scrub — do not edit; `npm run build:e2e-reporter` writes it ───
// From core/log/project-log.cjs:
const SECRET_NAME_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIAL|AUTH|PRIVATE|URI|DSN|CONN)/i;

function toPosix(p) {
  return p.replace(/\\/g, '/');
}

function scrubPaths(text, projectRoot, opts) {
  const o = opts || {};
  const mark = typeof o.mark === 'string' ? o.mark : '[outside-project]';
  const root = projectRoot ? toPosix(path.resolve(projectRoot)).replace(/\/+$/, '') : null;
  const rootCmp = root ? root.toLowerCase() : null;
  const fix = (match) => {
    const p = toPosix(match);
    if (rootCmp) {
      const cmp = p.toLowerCase();
      if (cmp === rootCmp) return '.';
      if (cmp.startsWith(rootCmp + '/')) return p.slice(root.length + 1);
    }
    return mark;
  };
  // Windows drive paths (C:\x\y or C:/x/y) and UNC paths (\\host\share).
  let out = text.replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/][^\s"'`<>|,;)\]]*/g, fix);
  out = out.replace(/\\\\[^\s"'`<>|,;)\]]+/g, mark);
  if (o.strict) out = out.replace(/(?<![\w:/\\])\/\/[\w.$-]+\/[^\s"'`<>|,;)\]]*/g, mark);
  // POSIX absolute paths and ~ paths. The lookbehind keeps URLs
  // (`https://host/x`) and relative paths (`core/log/x.cjs`) untouched.
  // `@` before the slash is an import alias (`@/components/Button`), not a host path (review 2 of 44.10.2, N2).
  // Only an `@` that starts a word: `x@/etc/shadow` is still a path.
  // Strict only (story 42.1.10): `</name>` is a closing tag (`</dialog>`) and `)/x` is code
  // (`cq()/cq-down()`), not a host path; `</etc/x>` and `(/etc/x)` are still paths.
  // After `)`, only a path of two segments or more counts (`$(HOME)/.ssh/id_rsa`, `a()/etc/shadow` — review 1 of
  // 42.1.10, B1); one segment after `)` is code (`cq()/cq-down()`).
  const posix = o.strict ? /(?<![\w./\\~\]%-])(?:(?<!\))|(?=~?\/[\w.@+-]+\/[\w.@+-]))(?!(?<=<)\/[A-Za-z][\w-]*\s*>)(?<!(?:^|[\s"'`(])@)~?\/(?:[\w.@+-]+\/)*[\w.@+-]+/g : /(?<![\w.:/\\~\]-])~?\/(?:[\w.@+-]+\/)*[\w.@+-]+/g;
  out = out.replace(posix, (m) => {
    if (m.startsWith('~')) return mark;
    return fix(m);
  });
  return out;
}

function scrubSecrets(text, env) {
  let out = text;
  // Values of secret-named variables actually set in this process.
  const e = env || process.env;
  for (const name of Object.keys(e)) {
    const value = e[name];
    if (typeof value !== 'string' || value.length < 8) continue;
    if (!SECRET_NAME_RE.test(name)) continue;
    if (out.includes(value)) out = out.split(value).join(`[redacted:${name}]`);
  }
  // NAME=value where NAME reads like an env variable: the value never lands.
  out = out.replace(/\b([A-Z][A-Z0-9_]{2,})\s*=\s*("[^"]*"|'[^']*'|[^\s,;]+)/g, '$1=[redacted]');
  // Credentials inside a URL.
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[redacted]@');
  // Bearer tokens, common key shapes, private key blocks, long opaque strings.
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/g, '$1 [redacted]');
  out = out.replace(/\b(sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abprs]|npm|AKIA)[-_][A-Za-z0-9_-]{12,}/g, '[redacted]');
  out = out.replace(/\bAKIA[A-Z0-9]{12,}\b/g, '[redacted]');
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----.*/g, '[redacted]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, '[redacted]');
  // (No `/`, `-`, `_` or `.` in the run, so project paths and story slugs pass.)
  out = out.replace(/\b(?=[A-Za-z0-9+]*\d)(?=[A-Za-z0-9+]*[A-Za-z])[A-Za-z0-9+]{32,}={0,2}/g, '[redacted]');
  return out;
}

// From core/log/scrub-outside.cjs:
const MARKS = Object.freeze({
  path: '[path removed]',
  address: '[address removed]',
  key: '[key removed]',
  email: '[email removed]',
  secret: '[redacted]'
});

/** Every mark this scrub (and the page scrubs before it) puts in a text — for callers that must not compress a mark into a word. */
const MARK_RE = /\[(?:path|address|key|email) removed\]|\[redacted(?::[A-Za-z0-9_]+)?\]|\[outside-project\]/g;

const SECRET_KEY = '[\\w-]*(?:passw(?:or)?d|passwd|pwd|secret|api[_-]?key|access[_-]?key|private[_-]?key|auth[_-]?token|access[_-]?token)[\\w-]*';
const KEY_VALUE_RE = new RegExp(`\\b(${SECRET_KEY})(["']?\\s*[:=]\\s*)("[^"\\n]*"|'[^'\\n]*'|[^\\s,;]+)`, 'gi');

// A host path with spaces (story 42.1.10, N1). A folder name may hold up to two
// spaces when a separator follows it; the last part stops at the first space.
const SEG = '[^\\\\/\\s"\'`<>|,;)\\]]+';
const SPACED_DIRS = `(?:${SEG}(?: ${SEG}){0,2}[\\\\/])*`;
const LAST = '[^\\s"\'`<>|,;)\\]]*';
const SPACED_PATH_RE = new RegExp(
  `(?:(?<![A-Za-z0-9])[A-Za-z]:[\\\\/]|\\\\\\\\|(?<![\\w./\\\\~\\]%-])(?:~\\/|\\/(?:home|Users|mnt|media|Volumes)\\/))${SPACED_DIRS}${LAST}`,
  'g'
);
// What an earlier scrub that stopped at a space left after its mark: one or two words, a separator, the rest.
const PATH_TAIL_RE = new RegExp(`\\[path removed\\](?: ${SEG}){1,2}[\\\\/]${SPACED_DIRS}${LAST}`, 'g');
// A quoted absolute path: drive, UNC, `~/` or `/` — to its closing quote, on one line.
const QUOTED_PATH_RE = /(["'])(?:[A-Za-z]:[\\/]|\\\\|~\/|\/(?=[\w.~-])(?!\/))[^"'\n]*\1/g;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {string} text
 * @param {{ values?: string[], projectRoot?: string, env?: object }} [opts]
 *   `values` — known secret values (a server's own env) to take out by value;
 *   `projectRoot` — a path inside it is made relative; `env` — passed to
 *   `scrubSecrets` (default: this process's env).
 * @returns {string}
 */
function scrubForOutside(text, opts) {
  if (text == null) return text;
  const o = opts || {};
  let t = String(text).replace(/\r\n?/g, '\n');

  // 1. A whole key block, across its lines.
  t = t.replace(/-----BEGIN [A-Z0-9 ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*-----|$)/g, MARKS.key);

  // 2. Values the caller knows, longest first so a value inside another is not left half.
  const values = (Array.isArray(o.values) ? o.values : []).filter((v) => typeof v === 'string' && v.length >= 6).sort((a, b) => b.length - a.length);
  for (const v of values) t = t.replace(new RegExp(escapeRe(v), 'g'), MARKS.secret);

  // 3. URLs: a file URL is a path; any other is an address.
  t = t.replace(/\bfile:\/\/[^\s"'`<>)]*/gi, MARKS.path);
  t = t.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>)]+/gi, MARKS.address);

  // 4. user:pass@host with no scheme; and a git address `git@host:owner/repo.git`
  //    taken whole, so the owner and the repo name do not stay (story 42.1.10, N1).
  t = t.replace(/(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+:(?!\/\/)[^\s"'`<>)]+/g, MARKS.address);
  t = t.replace(/(?<![\w.%+-])[\w.%+-]+:[^\s@/:"'`]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?::\d+)?(?:\/[^\s"'`<>)]*)?/g, MARKS.address);

  // 5. Email addresses.
  t = t.replace(/(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, MARKS.email);
  //    An earlier scrub that took only the `git@host` of a git address left
  //    `[email removed]:owner/repo.git` (story 43.2.1, review 1, S1): the rest goes too.
  t = t.replace(/\[email removed\]:(?!\/\/)[^\s"'`<>)]+/g, MARKS.address);

  // 6. A secret-sounding key and its value, any case.
  t = t.replace(KEY_VALUE_RE, (m, k, sep, v) => (v.startsWith('[') ? m : `${k}${sep}${MARKS.secret}`));

  // 7. A 40-character AWS-style secret.
  t = t.replace(/(?<![A-Za-z0-9/+=])(?=[A-Za-z0-9/+]*\d)(?=(?:[A-Za-z0-9/+]*[A-Z]){4})(?=(?:[A-Za-z0-9/+]*[a-z]){4})[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g, MARKS.secret);

  // 8. Hex runs of 24 or more.
  t = t.replace(/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{24,}\b/gi, MARKS.secret);

  // 9a. A host path with a space in it, taken whole (story 42.1.10, N1) — the
  //     log's path rules stop at a space and would leave `Files\App\key.txt`.
  //     A quoted absolute path goes whole, to its closing quote; an unquoted one
  //     goes across a space when the words after it reach another separator
  //     (`C:\Program Files\App\key.txt`, `C:\Users\First Last\x`,
  //     `/home/jerry/My Documents/secret.txt`), at most two spaces a folder.
  //     A path with no space is left to step 9, as before.
  const root = o.projectRoot ? path.resolve(o.projectRoot).replace(/\\/g, '/').replace(/\/+$/, '') : null;
  const spaced = (p) => {
    if (!/\s/.test(p)) return p;
    const posix = p.replace(/\\/g, '/');
    if (root && posix.toLowerCase().startsWith(root.toLowerCase() + '/')) return posix.slice(root.length + 1);
    return MARKS.path;
  };
  t = t.replace(QUOTED_PATH_RE, (m, q) => `${q}${spaced(m.slice(1, -1))}${q}`);
  t = t.replace(SPACED_PATH_RE, spaced);
  //     An earlier scrub that stopped at the space (the sheet reader's, the
  //     page's) left `[path removed] Files\App\key.txt`: the rest goes too.
  t = t.replace(PATH_TAIL_RE, MARKS.path);

  // 9. Host paths — the log's function, strict.
  t = scrubPaths(t, o.projectRoot, { mark: MARKS.path, strict: true });

  // 9b. `NAME=` before a mark from the steps above: the whole value is already
  //     gone, so say [redacted] — otherwise step 10's `NAME=value` rule takes
  //     only `[address` and leaves ` removed]` behind (story 42.1.10).
  t = t.replace(/\b([A-Z][A-Z0-9_]{2,})(\s*=\s*)\[(?:path|address|key|email) removed\]/g, '$1$2' + MARKS.secret);

  // 10. The log's secret shapes and this process's secret-named values.
  return scrubSecrets(t, o.env);
}

const builtInScrub = scrubForOutside;
// ─── END GENERATED ───

// ─── small helpers ────────────────────────────────────────────────────────────

/** CI is set and is not a "no" (`CI=false`, `CI=0` and an empty value are not CI). */
const isCi = (v) => typeof v === "string" && v.trim() !== "" && !["false", "0", "no"].includes(v.trim().toLowerCase());

/** Write whole or not at all; a failed rename takes its temporary file away (review 1, N3). */
function writeWhole(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  try {
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    throw err;
  }
}

const stripAnsi = (s) => String(s).replace(/\u001b\[[0-9;]*[A-Za-z]/g, ''); // eslint-disable-line no-control-regex
const sanitizeForFilePath = (s) => s.replace(/[\x00-\x2C\x2E-\x2F\x3A-\x40\x5B-\x60\x7B-\x7F]+/g, '-'); // Playwright's own rule

function readText(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
}

function mtimeIso(file) {
  try { return fs.statSync(file).mtime.toISOString(); } catch { return null; }
}

/** The commit, from the `.git` files above the project root. No program is started. */
function readCommit(root, env) {
  const given = String(env.GREMLIN_E2E_COMMIT || '').trim().toLowerCase();
  const dirtyWord = String(env.GREMLIN_E2E_DIRTY || '').trim().toLowerCase();
  const dirty = dirtyWord === 'yes' ? true : dirtyWord === 'no' ? false : 'not known';
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(given)) return { sha: given, dirty };
  let dir = path.resolve(root);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let gitDir = null;
    try {
      if (fs.statSync(dotGit).isDirectory()) gitDir = dotGit;
      else {
        const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) || '');
        if (m) gitDir = path.resolve(dir, m[1].trim());
      }
    } catch { /* no .git here */ }
    if (gitDir) {
      const sha = shaOf(gitDir);
      return { sha, dirty: sha ? dirty : 'not known' };
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const ci = String(env.GITHUB_SHA || '').trim().toLowerCase();
  return { sha: /^[0-9a-f]{40}$/.test(ci) ? ci : null, dirty };
}

function shaOf(gitDir) {
  const head = (readText(path.join(gitDir, 'HEAD')) || '').trim();
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(head)) return head;
  const m = /^ref:\s*(refs\/[\w./-]+)$/.exec(head);
  if (!m || m[1].includes('..')) return null;
  const common = (readText(path.join(gitDir, 'commondir')) || '').trim();
  const dirs = [gitDir];
  if (common) dirs.push(path.resolve(gitDir, common));
  for (const d of dirs) {
    const loose = (readText(path.join(d, ...m[1].split('/'))) || '').trim();
    if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(loose)) return loose;
  }
  for (const d of dirs) {
    for (const line of (readText(path.join(d, 'packed-refs')) || '').split(/\r?\n/)) {
      const p = /^([0-9a-f]{40}|[0-9a-f]{64}) (.+)$/.exec(line.trim());
      if (p && p[2] === m[1]) return p[1];
    }
  }
  return null;
}

// ─── building the summary (pure: everything comes in as arguments) ───────────

function walkSteps(steps, depth, visit) {
  for (const s of steps || []) {
    visit(s, depth);
    walkSteps(s.steps, depth + 1, visit);
  }
}

/** The deepest failing `test.step`, or "not in a step". */
function failingStep(result) {
  let best = null;
  walkSteps(result.steps, 0, (s, depth) => {
    if (s.category === 'test.step' && s.error && (!best || depth >= best.depth)) best = { title: s.title, depth };
  });
  return best ? best.title : 'not in a step';
}

function titleOf(test) {
  const parts = [];
  for (let s = test.parent; s; s = s.parent) if (s.type === 'describe' && s.title) parts.unshift(s.title);
  parts.push(test.title);
  return parts.join(' › ');
}

function projectOf(test) {
  for (let s = test.parent; s; s = s.parent) {
    if (typeof s.project === 'function') {
      const p = s.project();
      if (p) return p;
    }
  }
  return null;
}

/**
 * @param {object} a
 *   tests, status, configDir, root, projectName, template, reportDir, jsonFile,
 *   startedAt, endedAt, env, scrub (fn), scrubName ('forge'|'built-in'), platform
 */
function buildSummary(a) {
  const root = path.resolve(a.root);
  const rel = (abs) => {
    if (!abs || typeof abs !== 'string') return null;
    const r = path.relative(root, path.resolve(abs));
    if (!r || r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r)) return null;
    return r.split(path.sep).join('/');
  };
  const scrub = (s) => a.scrub(String(s), { projectRoot: root });
  const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0, total: 0 };
  const failures = [];
  const pages = new Map();
  let sawScreenshot = false;

  for (const test of a.tests) {
    counts.total++;
    const outcome = test.outcome();
    if (outcome === 'expected') counts.passed++;
    else if (outcome === 'flaky') counts.flaky++;
    else if (outcome === 'skipped') counts.skipped++;
    else counts.failed++;
    const results = test.results || [];
    const last = results[results.length - 1];
    const project = projectOf(test);
    const projectName = project ? project.name || '' : '';
    const file = rel(test.location && test.location.file);

    if (outcome === 'unexpected' && last) {
      const err = last.error || (last.errors && last.errors[0]) || null;
      let first = null;
      if (err && (err.message || err.value)) {
        const line = stripAnsi(err.message || err.value).split(/\r?\n/).find((l) => l.trim() !== '');
        if (line) first = scrub(line.trim()).replace(/\s+/g, ' ').slice(0, ERROR_CAP);
      }
      const atts = last.attachments || [];
      const shot = atts.find((x) => x.name === 'screenshot' && x.path) || atts.find((x) => x.path && /^image\//.test(x.contentType || '') && /-actual\.[a-z]+$/.test(x.name || ''));
      failures.push({
        title: scrub(titleOf(test)),
        file: file || '[outside the project root]',
        line: test.location && Number.isInteger(test.location.line) ? test.location.line : null,
        project: scrub(projectName),
        step: scrub(failingStep(last)),
        error: first,
        screenshot: shot ? rel(shot.path) : null
      });
    }

    if (!last) continue;
    const shots = [];
    walkSteps(last.steps, 0, (s) => {
      if (s.category !== 'expect') return;
      const m = SCREENSHOT_STEP.exec(s.title || '');
      if (m) shots.push({ name: m[1] || '', failed: !!s.error });
    });
    if (shots.length) sawScreenshot = true;
    const atts = last.attachments || [];
    const time = last.startTime ? new Date(new Date(last.startTime).getTime() + (last.duration || 0)) : null;
    // The `-actual` pictures a named screenshot claims; what is left belongs to unnamed ones, in order.
    const claimed = new Set();
    const baseOf = (name) => { const ext = path.extname(name); return { ext, base: sanitizeForFilePath(name.slice(0, name.length - ext.length)) }; };
    for (const s of shots) if (s.name) { const { ext, base } = baseOf(s.name); claimed.add(`${base}-actual${ext}`); }
    const unclaimed = atts.filter((x) => x.path && /-actual\.[A-Za-z0-9]+$/.test(x.name || '') && !claimed.has(x.name));
    let unnamed = 0;
    for (const s of shots) {
      // Review 2, N7: an unnamed screenshot is named after its test too, so two tests in one spec file never share a page.
      const name = s.name || `(unnamed ${++unnamed} in "${titleOf(test)}")`;
      // Story 43.2.1 review 1, B2: one page per browser project, spec file and snapshot name.
      const key = `${projectName}\u0000${file}\u0000${name}`;
      let actual = null;
      let diff = null;
      if (s.name) {
        const { ext, base } = baseOf(s.name);
        actual = atts.find((x) => x.path && x.name === `${base}-actual${ext}`) || null;
        diff = atts.find((x) => x.path && x.name === `${base}-diff${ext}`) || null;
      } else if (s.failed) {
        actual = unclaimed.shift() || null;
        if (actual) diff = atts.find((x) => x.path && x.name === actual.name.replace(/-actual(\.[A-Za-z0-9]+)$/, '-diff$1')) || null;
      }
      let entry;
      if (actual || s.failed) {
        // B3: a failed screenshot is always "actual" — with the picture Playwright wrote, or a note when there is none.
        entry = { name: scrub(name), project: scrub(projectName), file, kind: 'actual', path: actual ? rel(actual.path) : null, time: actual ? mtimeIso(actual.path) : null };
        if (diff && rel(diff.path)) entry.diff = rel(diff.path);
        if (!entry.path) entry.note = actual ? 'the picture Playwright wrote is outside the project root' : 'the picture of the failed screenshot was not found';
      } else {
        const found = s.name && project ? baselinePath(a, project, test, s.name) : null;
        const p = found && fs.existsSync(found) ? rel(found) : null;
        entry = { name: scrub(name), project: scrub(projectName), file, kind: 'baseline', path: p, time: p ? mtimeIso(found) : null };
        if (!p) entry.note = s.name ? 'baseline not found' : 'baseline not found: the snapshot has no name';
      }
      const prev = pages.get(key);
      const at = (e) => (e.time ? Date.parse(e.time) : time ? time.getTime() : 0);
      if (!prev || at(entry) >= at(prev)) pages.set(key, entry);
    }
  }

  return {
    shape: SHAPE,
    project: scrub(a.projectName),
    commit: readCommit(root, a.env),
    startedAt: a.startedAt.toISOString(),
    endedAt: a.endedAt.toISOString(),
    ranAt: isCi(a.env.CI) ? 'ci' : 'local',
    status: a.status === 'passed' ? 'passed' : 'failed',
    counts,
    failures,
    pages: sawScreenshot ? [...pages.values()] : { none: NO_VISUAL },
    report: a.reportDir ? rel(a.reportDir) : null,
    json: a.jsonFile ? rel(a.jsonFile) : null,
    scrub: a.scrubName
  };
}

/** Where Playwright keeps the committed baseline for `name` — its own template rules, read, not guessed. */
function baselinePath(a, project, test, name) {
  const template = a.template || DEFAULT_TEMPLATE;
  if (/\{.?testName\}/.test(template)) return null; // not read: the sanitised test name is Playwright's inside
  const testFile = test.location && test.location.file;
  if (!testFile || !project.testDir) return null;
  const ext = path.extname(name);
  const nameArgument = sanitizeForFilePath(name.slice(0, name.length - ext.length));
  const relFile = path.relative(project.testDir, testFile);
  const parsed = path.parse(relFile);
  const projectSeg = sanitizeForFilePath(project.name || '');
  const out = template
    .replace(/\{(.)?testDir\}/g, '$1' + project.testDir)
    .replace(/\{(.)?snapshotDir\}/g, '$1' + (project.snapshotDir || project.testDir))
    .replace(/\{(.)?snapshotSuffix\}/g, '')
    .replace(/\{(.)?testFileDir\}/g, '$1' + parsed.dir)
    .replace(/\{(.)?platform\}/g, '$1' + (a.platform || process.platform))
    .replace(/\{(.)?projectName\}/g, projectSeg ? '$1' + projectSeg : '')
    .replace(/\{(.)?testFileBaseName\}/g, '$1' + parsed.name)
    .replace(/\{(.)?testFileName\}/g, '$1' + parsed.base)
    .replace(/\{(.)?testFilePath\}/g, '$1' + relFile)
    .replace(/\{(.)?arg\}/g, '$1' + nameArgument)
    .replace(/\{(.)?ext\}/g, ext ? '$1' + ext : '');
  return path.normalize(path.resolve(a.configDir, out));
}

// ─── the reporter ─────────────────────────────────────────────────────────────

function reporterOption(config, name) {
  for (const r of config.reporter || []) {
    const [id, opts] = Array.isArray(r) ? r : [r, {}];
    if (id === name) return opts || {};
  }
  return null;
}

class GremlinResultsReporter {
  constructor(options) {
    this.options = options || {};
  }

  printsToStdio() { return false; }

  onBegin(config, suite) {
    this.config = config;
    this.suite = suite;
    this.startedAt = new Date();
  }

  onEnd(result) {
    // A run cut short writes nothing: the last summary stays as it was.
    if (!result || (result.status !== 'passed' && result.status !== 'failed')) return;
    try {
      this.write(result);
    } catch (err) {
      process.stderr.write(`[gremlin-results-reporter] summary.json not written: ${err && err.message ? err.message.split('\n')[0] : err}\n`);
    }
  }

  write(result) {
    const o = this.options;
    const env = process.env;
    const configDir = this.config.configFile ? path.dirname(this.config.configFile) : process.cwd();
    const root = path.resolve(configDir, o.projectRoot || '.');
    const start = o.start || env.GREMLIN_E2E_START || null;
    if (start && !START_NAME.test(start)) throw new Error('the start name is not letters, digits and dashes');
    let scrub = builtInScrub;
    let scrubName = 'built-in';
    if (o.scrub) {
      try {
        const mod = require(path.resolve(configDir, o.scrub)); // eslint-disable-line global-require
        if (typeof mod.scrubForOutside === 'function') { scrub = mod.scrubForOutside; scrubName = 'forge'; }
      } catch { /* the built-in scrub stays, and the summary says so */ }
    }
    let projectName = o.project;
    if (!projectName) {
      try { projectName = JSON.parse(readText(path.join(root, 'package.json')) || '{}').name; } catch { projectName = null; }
    }
    const html = reporterOption(this.config, 'html');
    const json = reporterOption(this.config, 'json');
    const summary = buildSummary({
      tests: this.suite.allTests(),
      status: result.status,
      configDir,
      root,
      projectName: projectName || path.basename(root),
      template: o.snapshotPathTemplate,
      reportDir: html ? path.resolve(configDir, html.outputFolder || env.PLAYWRIGHT_HTML_OUTPUT_DIR || 'playwright-report') : null,
      jsonFile: json && (json.outputFile || env.PLAYWRIGHT_JSON_OUTPUT_FILE) ? path.resolve(configDir, json.outputFile || env.PLAYWRIGHT_JSON_OUTPUT_FILE) : null,
      startedAt: this.startedAt || new Date(),
      endedAt: new Date(),
      env,
      scrub,
      scrubName
    });
    const dir = start ? path.join(root, '.gremlin-forge', 'e2e', 'starts', start) : path.join(root, '.gremlin-forge', 'e2e');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'summary.json');
    writeWhole(file, JSON.stringify(summary, null, 2) + '\n');
  }
}

module.exports = GremlinResultsReporter;
module.exports.buildSummary = buildSummary;
module.exports.builtInScrub = builtInScrub;
module.exports.isCi = isCi;
module.exports.writeWhole = writeWhole;
module.exports.readCommit = readCommit;
module.exports.baselinePath = baselinePath;
module.exports.failingStep = failingStep;
