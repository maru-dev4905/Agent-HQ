import { HOOK_FIELDS } from '@agent-hq/adapter-claude-code/allowlist';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { writeFully } from './fsutil.js';

/**
 * Installing the Agent HQ hook into a Claude Code settings file (HQ-207, ADR-0007 §11).
 * - Only into a file the user names; the user's global settings (`~/.claude/`) are never
 *   written — the snippet is printed for the user to add by hand (RSK-009).
 * - Exec form (`command` + `args`, no shell): the node binary, the hook script and the
 *   Bridge home are absolute paths fixed at install time.
 * - Other hooks (Orca, iTerm2, …) and every other setting are kept; our entries are found by
 *   the hook script path, so installing twice adds nothing and removing takes only ours.
 */

/** Every hook the adapter maps (RES-002 §4). */
export const HOOK_EVENTS = Object.keys(HOOK_FIELDS);

/** Seconds (ADR-0007 §11, RES-002 §8): SessionEnd shares a 1.5 s budget with other hooks. */
const TIMEOUT_S = 2;
const SESSION_END_TIMEOUT_S = 1;

export interface HookTarget {
  node: string;
  script: string;
  home: string;
}

export interface CommandHook {
  type: 'command';
  command: string;
  args: string[];
  timeout: number;
}

type Settings = Record<string, unknown>;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function hookFor(target: HookTarget, event: string): CommandHook {
  return {
    type: 'command',
    command: target.node,
    args: [target.script, '--home', target.home],
    timeout: event === 'SessionEnd' ? SESSION_END_TIMEOUT_S : TIMEOUT_S,
  };
}

/** Ours: a command hook whose first argument is an Agent HQ hook script. */
export function isOurs(hook: unknown): boolean {
  if (!isRecord(hook) || !Array.isArray(hook['args'])) return false;
  const first: unknown = hook['args'][0];
  return (
    typeof first === 'string' &&
    basename(first) === 'hook-bin.js' &&
    hook['args'].includes('--home')
  );
}

/** Returns a copy without our hooks; groups left empty by that are dropped. */
export function removeHooks(settings: Settings): { settings: Settings; removed: number } {
  const next = structuredClone(settings);
  let removed = 0;
  const hooks = next['hooks'];
  if (!isRecord(hooks)) return { settings: next, removed };
  for (const [event, groups] of Object.entries(hooks)) {
    if (!Array.isArray(groups)) continue;
    const kept = groups.flatMap((group: unknown) => {
      if (!isRecord(group) || !Array.isArray(group['hooks'])) return [group];
      const inner = group['hooks'].filter((h: unknown) => {
        const ours = isOurs(h);
        if (ours) removed += 1;
        return !ours;
      });
      if (inner.length === group['hooks'].length) return [group];
      return inner.length === 0 ? [] : [{ ...group, hooks: inner }];
    });
    if (kept.length === 0) delete hooks[event];
    else hooks[event] = kept;
  }
  if (Object.keys(hooks).length === 0) delete next['hooks'];
  return { settings: next, removed };
}

/** Our hook for every mapped event, in a group of its own (no matcher: all occurrences). */
export function addHooks(
  settings: Settings,
  target: HookTarget,
): { settings: Settings; added: number } {
  const { settings: clean } = removeHooks(settings);
  const hooks = isRecord(clean['hooks']) ? clean['hooks'] : {};
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as unknown[]) : [];
    hooks[event] = [...groups, { hooks: [hookFor(target, event)] }];
  }
  return { settings: { ...clean, hooks }, added: HOOK_EVENTS.length };
}

/** Resolves through symlinks with the OS's own spelling (`.native` also fixes letter case). */
function realOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

/** Real path of a file that may not exist yet: its parent resolved, then its name. */
function realFile(path: string): string {
  const resolved = resolve(path);
  return join(realOrSelf(dirname(resolved)), basename(resolved));
}

/**
 * The user's own Claude Code directory: never written by the installer. Both sides are
 * resolved to real paths, and on macOS (case-insensitive by default) compared ignoring
 * case, so `~/.CLAUDE/…` or a project directory symlinked into `~/.claude` is refused too.
 */
export function isUserGlobal(path: string, userHome: string, platform = process.platform): boolean {
  const fold = (p: string) => (platform === 'darwin' ? p.toLowerCase() : p);
  const globals = [join(userHome, '.claude'), realOrSelf(join(userHome, '.claude'))].map(fold);
  const candidates = [resolve(path), realFile(path)].map(fold);
  return candidates.some((c) => globals.some((g) => c === g || c.startsWith(`${g}/`)));
}

/** Whether the user's global settings already run the Agent HQ hook (read only). */
export function globalHasOurHook(userHome: string): boolean {
  try {
    const settings = readSettings(join(userHome, '.claude', 'settings.json'));
    return removeHooks(settings).removed > 0;
  } catch {
    return false;
  }
}

export function readSettings(path: string): Settings {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, 'utf8');
  if (text.trim() === '') return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; fix it first (nothing was changed)`);
  }
  if (!isRecord(value)) throw new Error(`${path} is not a JSON object (nothing was changed)`);
  return value;
}

/**
 * Writes atomically, keeping the file's permissions, after copying the original to a
 * timestamped backup next to it. Returns the backup path (null when there was no file).
 */
export function writeSettings(path: string, settings: Settings, now: Date): string | null {
  let backup: string | null = null;
  let mode = 0o600;
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`${path} is not a regular file (nothing was changed)`);
    }
    mode = stat.mode & 0o777;
    backup = `${path}.agent-hq-backup-${now.toISOString().replace(/[:.]/g, '-')}`;
    // EXCL: never write through something already sitting at the backup name.
    copyFileSync(path, backup, constants.COPYFILE_EXCL);
  }
  const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  const fd = openSync(tmp, 'wx', mode);
  try {
    try {
      writeFully(fd, `${JSON.stringify(settings, null, 2)}\n`);
      // The umask trimmed the mode given to open: set the original permissions exactly.
      fchmodSync(fd, mode);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  return backup;
}

/** The settings JSON a user can paste into a file the installer does not touch. */
export function snippet(target: HookTarget): string {
  return JSON.stringify(addHooks({}, target).settings, null, 2);
}
