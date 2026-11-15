import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { detectWorktreeInstall, updateWorktreeInstall } from '../scripts/worktree-update.mjs';

const PI = '@earendil-works/pi-coding-agent';

// A real repository with `main` and a linked worktree detached at its first commit (the deploy shape).
function fixture() {
 const base = realpathSync(mkdtempSync(join(tmpdir(), 'td-worktree-update-')));
 const repo = join(base, 'repo');
 const app = join(base, 'app');
 mkdirSync(repo);
 const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', ...args],
  {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim();
 git(repo, 'init', '-q', '-b', 'main');
 writeFileSync(join(repo, 'package.json'), JSON.stringify({name: 'tomidev', version: '1.0.0'}));
 writeFileSync(join(repo, 'pnpm-lock.yaml'), 'pi: 1.0.0\n');
 writeFileSync(join(repo, '.gitignore'), 'node_modules\n');
 writeFileSync(join(repo, 'index.js'), 'one\n');
 git(repo, 'add', '.');
 git(repo, 'commit', '-q', '-m', 'one');
 const first = git(repo, 'rev-parse', 'HEAD');
 git(repo, 'worktree', 'add', '-q', '--detach', app, first);
 const pi = (version: string) => {
  mkdirSync(join(app, 'node_modules', PI), {recursive: true});
  writeFileSync(join(app, 'node_modules', PI, 'package.json'), JSON.stringify({name: PI, version}));
 };
 pi('1.0.0');
 const commit = (files: Record<string, string>, message: string) => {
  for (const [name, text] of Object.entries(files)) writeFileSync(join(repo, name), text);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
 };
 return {base, repo, app, first, git, pi, commit, cleanup: () => rmSync(base, {recursive: true, force: true})};
}

test('detects only a detached linked worktree whose repository has main', t => {
 const f = fixture();
 t.after(f.cleanup);
 assert.equal(detectWorktreeInstall(f.repo), undefined, 'the main checkout is not a deploy');
 const found = detectWorktreeInstall(f.app);
 assert.equal(found?.head, f.first);
 assert.equal(found?.main, f.first);
 assert.equal(found?.root, f.app);
 f.git(f.app, 'switch', '-q', '-c', 'feature');
 assert.equal(detectWorktreeInstall(f.app), undefined, 'a worktree on a branch is not a deploy');
 assert.equal(detectWorktreeInstall(f.base), undefined, 'a plain directory is not a deploy');
});

test('reports an up-to-date deploy without touching it', t => {
 const f = fixture();
 t.after(f.cleanup);
 const lines: string[] = [];
 let installs = 0;
 const code = updateWorktreeInstall(detectWorktreeInstall(f.app), {out: line => lines.push(line), installDeps: () => { installs++; return {code: 0}; }});
 assert.equal(code, 0);
 assert.equal(installs, 0);
 assert.match(lines.join('\n'), /already at main \([0-9a-f]{12}\); tomidev 1\.0\.0, Pi 1\.0\.0\./);
});

test('fast-forwards to main without reinstalling when the dependency files are unchanged', t => {
 const f = fixture();
 t.after(f.cleanup);
 const next = f.commit({'index.js': 'two\n'}, 'code only');
 const lines: string[] = [];
 let installs = 0;
 updateWorktreeInstall(detectWorktreeInstall(f.app), {out: line => lines.push(line), installDeps: () => { installs++; return {code: 0}; }});
 assert.equal(installs, 0);
 assert.equal(f.git(f.app, 'rev-parse', 'HEAD'), next);
 assert.equal(readFileSync(join(f.app, 'index.js'), 'utf8'), 'two\n');
 assert.match(lines.at(-1)!, new RegExp(`deployed main ${f.first.slice(0, 12)} -> ${next.slice(0, 12)} .*tomidev 1\\.0\\.0, Pi 1\\.0\\.0\\.`));
});

test('reinstalls from the frozen lockfile when it changed and reads both versions back', t => {
 const f = fixture();
 t.after(f.cleanup);
 f.commit({'pnpm-lock.yaml': 'pi: 1.1.0\n', 'package.json': JSON.stringify({name: 'tomidev', version: '1.1.0'})}, 'bump');
 const lines: string[] = [];
 const cwds: string[] = [];
 updateWorktreeInstall(detectWorktreeInstall(f.app), {out: line => lines.push(line), installDeps: cwd => { cwds.push(cwd); f.pi('1.1.0'); return {code: 0}; }});
 assert.deepEqual(cwds, [f.app]);
 assert.match(lines.at(-1)!, /tomidev 1\.0\.0 -> 1\.1\.0, Pi 1\.0\.0 -> 1\.1\.0\.$/);
});

test('restores the previous commit when the install fails', t => {
 const f = fixture();
 t.after(f.cleanup);
 f.commit({'pnpm-lock.yaml': 'pi: 1.1.0\n'}, 'bump');
 let calls = 0;
 assert.throws(() => updateWorktreeInstall(detectWorktreeInstall(f.app), {installDeps: () => ++calls === 1 ? {code: 1, stderr: 'ERR_PNPM_OUTDATED_LOCKFILE boom'} : {code: 0}}),
  /pnpm install --frozen-lockfile failed \(ERR_PNPM_OUTDATED_LOCKFILE boom\); restored [0-9a-f]{12}\./);
 assert.equal(calls, 2, 'the previous lockfile is reinstalled');
 assert.equal(f.git(f.app, 'rev-parse', 'HEAD'), f.first);
});

test('refuses a dirty deploy or one main does not contain, changing nothing', t => {
 const f = fixture();
 t.after(f.cleanup);
 f.commit({'index.js': 'two\n'}, 'two');
 writeFileSync(join(f.app, 'index.js'), 'local edit\n');
 assert.throws(() => updateWorktreeInstall(detectWorktreeInstall(f.app)), /has uncommitted changes.*No installation changed\./);
 assert.equal(f.git(f.app, 'rev-parse', 'HEAD'), f.first);
 f.git(f.app, 'checkout', '-q', '--', 'index.js');
 writeFileSync(join(f.app, 'local.js'), 'x\n');
 f.git(f.app, 'add', 'local.js');
 f.git(f.app, 'commit', '-q', '-m', 'diverged');
 const diverged = f.git(f.app, 'rev-parse', 'HEAD');
 assert.throws(() => updateWorktreeInstall(detectWorktreeInstall(f.app)), /does not contain the deployed commit.*No installation changed\./);
 assert.equal(f.git(f.app, 'rev-parse', 'HEAD'), diverged);
});
