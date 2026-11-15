// `tomidev update` for a deployed worktree: the launcher runs from a linked
// git worktree of the tomidev repository on a detached HEAD (the personal
// deploy at ~/.tomidev/app). Updating means deploying the local `main`:
// fast-forward the worktree to it and reinstall from the frozen lockfile when
// the dependency manifests changed, so the adjacent Pi follows the lockfile.
// Deliberately independent of the managed ownership proof in pi-update.mjs.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const PI = '@earendil-works/pi-coding-agent';
const BRANCH = 'main';
// Files whose change makes the installed node_modules stale.
const DEPENDENCY_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'];

const short = sha => sha.slice(0, 12);

function defaultRun(command, args, {cwd}) {
 const result = spawnSync(command, args, {cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' && command !== 'git'});
 return {code: result.status ?? (result.error ? 127 : 1), stdout: result.stdout ?? '', stderr: result.stderr ?? (result.error?.message ?? '')};
}

function defaultInstall(cwd, run) {
 return run('pnpm', ['install', '--frozen-lockfile'], {cwd});
}

function gitWith(run, cwd) {
 return (...args) => run('git', args, {cwd});
}

function versionAt(file) {
 try {
  const version = JSON.parse(readFileSync(file, 'utf8')).version;
  return typeof version === 'string' ? version : null;
 } catch {
  return null;
 }
}

const shellVersion = root => versionAt(join(root, 'package.json'));
const piVersion = root => versionAt(join(root, 'node_modules', PI, 'package.json'));

/** The worktree deploy `root` is, or undefined when `root` is anything else:
 * a linked worktree (its `.git` is a file and its git dir differs from the
 * shared one), on a detached HEAD, whose repository has a local `main`. */
export function detectWorktreeInstall(root, {run = defaultRun} = {}) {
 const dotGit = join(root, '.git');
 if (!existsSync(dotGit)) return undefined;
 try { if (!readFileSync(dotGit, 'utf8').startsWith('gitdir:')) return undefined; } catch { return undefined; }
 const git = gitWith(run, root);
 const dirs = git('rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel');
 if (dirs.code !== 0) return undefined;
 const [gitDir, commonDir, top] = dirs.stdout.trim().split('\n');
 if (!gitDir || !commonDir || !top || resolve(gitDir) === resolve(commonDir)) return undefined;
 if (resolve(top) !== resolve(root)) return undefined;
 if (git('symbolic-ref', '-q', 'HEAD').code === 0) return undefined;
 const head = git('rev-parse', '--verify', 'HEAD^{commit}');
 const main = git('rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}^{commit}`);
 if (head.code !== 0 || main.code !== 0) return undefined;
 return {root, commonDir, head: head.stdout.trim(), main: main.stdout.trim()};
}

/** Deploy `main` into the worktree at `install.root`. Returns 0 when the
 * worktree is at `main` afterwards; throws with a one-line reason, after
 * restoring the previous commit, when it cannot get there. */
export function updateWorktreeInstall(install, {run = defaultRun, installDeps = defaultInstall, out = () => {}} = {}) {
 const {root, head, main} = install;
 const git = gitWith(run, root);
 const beforeShell = shellVersion(root);
 const beforePi = piVersion(root);
 if (head === main) {
  out(`tomidev update: ${root} is already at ${BRANCH} (${short(main)}); tomidev ${beforeShell ?? 'unknown'}, Pi ${beforePi ?? 'unknown'}.`);
  return 0;
 }
 const status = git('status', '--porcelain', '--untracked-files=no');
 if (status.code !== 0) throw new Error(`tomidev update: git status failed in ${root}. No installation changed.`);
 if (status.stdout.trim() !== '') throw new Error(`tomidev update: ${root} has uncommitted changes; commit or discard them before deploying ${BRANCH}. No installation changed.`);
 if (git('merge-base', '--is-ancestor', head, main).code !== 0) {
  throw new Error(`tomidev update: ${BRANCH} (${short(main)}) does not contain the deployed commit ${short(head)}; deploy it by hand (git -C ${root} checkout --detach <commit>). No installation changed.`);
 }
 const changed = git('diff', '--quiet', head, main, '--', ...DEPENDENCY_FILES);
 const needsInstall = changed.code !== 0 || beforePi === null;
 const checkout = git('checkout', '--quiet', '--detach', main);
 if (checkout.code !== 0) throw new Error(`tomidev update: git checkout of ${BRANCH} failed in ${root}${checkout.stderr.trim() ? `: ${checkout.stderr.trim().split('\n').pop()}` : ''}. No installation changed.`);
 if (needsInstall) {
  out(`tomidev update: dependencies changed; running pnpm install --frozen-lockfile in ${root}.`);
  const installed = installDeps(root, run);
  if (installed.code !== 0) {
   const reason = String(installed.stderr || installed.stdout || '').trim().split('\n').filter(Boolean).pop();
   const back = git('checkout', '--quiet', '--detach', head);
   const restored = back.code === 0 && installDeps(root, run).code === 0;
   throw new Error(`tomidev update: pnpm install --frozen-lockfile failed${reason ? ` (${reason})` : ''}; ${restored ? `restored ${short(head)}` : `could not restore ${short(head)}; run git -C ${root} checkout --detach ${head} and pnpm install --frozen-lockfile`}.`);
  }
 }
 const afterShell = shellVersion(root);
 const afterPi = piVersion(root);
 const arrow = (before, after) => before === after ? `${after ?? 'unknown'}` : `${before ?? 'unknown'} -> ${after ?? 'unknown'}`;
 out(`tomidev update: deployed ${BRANCH} ${short(head)} -> ${short(main)} in ${root}; tomidev ${arrow(beforeShell, afterShell)}, Pi ${arrow(beforePi, afterPi)}.`);
 return 0;
}
