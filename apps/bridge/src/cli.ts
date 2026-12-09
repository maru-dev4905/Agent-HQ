import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CLAUDE_CODE_CAPABILITIES } from '@agent-hq/adapter-claude-code';
import type { CapabilitySnapshot } from '@agent-hq/contracts';
import { heartbeat, parseApiUrl, register, reportCapabilities } from './api.js';
import {
  readCredentials,
  removeStaleCredentialTmp,
  writeCredentials,
  type Credentials,
} from './credentials.js';
import { DEFAULT_HEARTBEAT, HeartbeatLoop, type HeartbeatState } from './heartbeat.js';
import { bridgePaths, checkHome, ensureHome, InsecurePathError, type BridgePaths } from './home.js';
import {
  addHooks,
  globalHasOurHook,
  HOOK_EVENTS,
  isUserGlobal,
  readSettings,
  removeHooks,
  snippet,
  writeSettings,
  type HookTarget,
} from './hooks.js';
import { acquireRunLock, quarantinedCount, runPipeline } from './runtime.js';
import type { SendOutcome } from './sender.js';
import { Outbox } from './outbox.js';

export const DEFAULT_API_URL = 'http://127.0.0.1:4000';
/** Bumped with Bridge releases; reported in the capability snapshot. */
export const BRIDGE_VERSION = '0.1.0';

const USAGE = `Usage: agent-hq-bridge <command>
  pair [--api <url>] [--replace]  Register with HQ. Reads the registration code from stdin
                                  (never from the command line, where other users can see it).
                                  --replace registers a new connection; the old one is left
                                  disconnected (revoke it with the admin CLI if needed).
  run                             Keep the connection alive (heartbeat) until stopped.
  status                          Show the pairing and check the Bridge directory.
  hooks install --settings <file> [--yes]
                                  Add the Agent HQ hook to a project's Claude Code settings
                                  (e.g. <project>/.claude/settings.local.json). Shows the
                                  change and asks first; keeps a backup and other hooks.
  hooks uninstall --settings <file> [--yes]
                                  Remove only the Agent HQ hook from that file.
  hooks print                     Print the settings snippet (for files the tool must not
                                  write, such as ~/.claude/settings.json).
The Bridge keeps its files in AGENT_HQ_BRIDGE_HOME (absolute) or ~/.agent-hq/bridge.`;

export interface CliIo {
  /** Node binary the installed hook runs with (default: this process's). */
  nodePath?: string;
  /** Absolute path of the built hook script (default: next to this file). */
  hookScript?: string;
  env: NodeJS.ProcessEnv;
  userHome: string;
  euid: number;
  stdout: (text: string) => void;
  /** Reads one line; `prompt` is shown first when stdin is a terminal. */
  readStdin: (prompt?: string) => Promise<string>;
  fetch: typeof fetch;
  now: () => Date;
  /** `run` resolves when this signal fires (SIGINT/SIGTERM in the binary). */
  stopSignal: AbortSignal;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (timer: unknown) => void;
  random?: () => number;
  heartbeatIntervalMs?: number;
  /** How often an idle Bridge looks at the spool (default 500 ms). */
  pollMs?: number;
}

/** Human-readable sending state. Never includes the token or an event value. */
export function describeSend(outcome: SendOutcome): string {
  switch (outcome.kind) {
    case 'wait':
      return `sending paused (${outcome.reason}); retrying in ${Math.round(outcome.ms / 1000)} s`;
    case 'config_error':
      return 'HQ refused events (Host/Origin not allowed): check the --api address; retrying slowly';
    case 'quarantined':
      return `set aside ${outcome.count} event(s) HQ refused (${outcome.code}); see \`agent-hq-bridge status\``;
    case 'split':
      return 'HQ refused a batch; retrying in smaller batches';
    case 'unauthorized':
      return describe({ kind: 'unauthorized' });
    case 'idle':
    case 'sent':
      return 'sending';
  }
}

/** Human-readable heartbeat state. Never includes the token. */
export function describe(state: HeartbeatState): string {
  switch (state.kind) {
    case 'connected':
      return `connected (heartbeat ${state.at})`;
    case 'retrying':
      return `HQ not reachable (${state.reason}); retrying in ${Math.round(state.nextInMs / 1000)} s`;
    case 'config_error':
      return 'HQ refused the request (Host/Origin not allowed): check the --api address used for pair; retrying slowly';
    case 'unauthorized':
      return 'the connection token was revoked or has expired: run `agent-hq-bridge pair --replace` with a new registration code';
    case 'stopped':
      return 'stopped';
  }
}

async function pair(argv: string[], io: CliIo): Promise<void> {
  let values: { api?: string; replace?: boolean };
  try {
    ({ values } = parseArgs({
      args: argv,
      options: { api: { type: 'string' }, replace: { type: 'boolean' } },
      strict: true,
    }));
  } catch {
    // parseArgs quotes the offending argument; it may be a code typed on the command line.
    throw new Error(
      `invalid arguments for pair (the registration code is read from stdin)\n${USAGE}`,
    );
  }
  const apiUrl = parseApiUrl(values.api ?? DEFAULT_API_URL);
  const paths = ensureHome(bridgePaths(io.env, io.userHome), io.euid);
  removeStaleCredentialTmp(paths);
  const existing = readCredentials(paths, io.euid);
  if (existing !== null && values.replace !== true) {
    throw new Error(
      `already paired as connection ${existing.connectionId}; use --replace to register again (a new connection)`,
    );
  }
  const code = (await io.readStdin('Registration code: ')).split('\n')[0]?.trim() ?? '';
  if (code === '') throw new Error('no registration code on stdin');

  const result = await register(io.fetch, apiUrl, code);
  switch (result.kind) {
    case 'ok':
      writeCredentials(paths, {
        apiUrl,
        connectionId: result.value.connectionId,
        workspaceId: result.value.workspaceId,
        token: result.value.token,
        tokenExpiresAt: result.value.tokenExpiresAt,
      });
      io.stdout(
        `paired as connection ${result.value.connectionId} (token expires ${result.value.tokenExpiresAt})\n`,
      );
      return;
    case 'unauthorized':
      throw new Error('the registration code is invalid, already used or expired');
    case 'config':
      throw new Error('HQ refused the request (Host/Origin not allowed): check --api');
    case 'retry':
      throw new Error(`HQ is not reachable at ${apiUrl} (${result.reason})`);
    case 'rejected':
      throw new Error(`HQ rejected the registration (HTTP ${result.status})`);
  }
}

async function run(io: CliIo): Promise<void> {
  const paths = ensureHome(bridgePaths(io.env, io.userHome), io.euid);
  removeStaleCredentialTmp(paths);
  const credentials = readCredentials(paths, io.euid);
  if (credentials === null) throw new Error('not paired: run `agent-hq-bridge pair` first');
  const release = acquireRunLock(paths, process.pid);
  try {
    await runLocked(io, paths, credentials);
  } finally {
    release();
  }
}

/** The snapshot this Bridge declares: the Claude Code adapter's, with the Bridge version. */
export const BRIDGE_CAPABILITIES: CapabilitySnapshot = {
  ...structuredClone(CLAUDE_CODE_CAPABILITIES),
  events: [...CLAUDE_CODE_CAPABILITIES.events],
  adapterVersion: BRIDGE_VERSION,
};

async function runLocked(io: CliIo, paths: BridgePaths, credentials: Credentials): Promise<void> {
  io.stdout(`connection ${credentials.connectionId} → ${credentials.apiUrl}\n`);
  // One controller stops both loops: the user's signal, or a refused token in either.
  const halt = new AbortController();
  io.stopSignal.addEventListener('abort', () => halt.abort(), { once: true });
  if (io.stopSignal.aborted) halt.abort();

  // Capabilities are declared alongside the loops (a slow HQ must not delay heartbeats): at
  // start, and again after a reconnect while HQ could not be reached. A refusal that will
  // not change (404 from an older HQ, 400, 403) is reported once and not retried.
  let capabilities: 'pending' | 'sending' | 'done' | 'refused' = 'pending';
  let toldUnreported = false;
  const declare = () => {
    if (capabilities !== 'pending' || halt.signal.aborted) return;
    capabilities = 'sending';
    void reportCapabilities(io.fetch, credentials, BRIDGE_CAPABILITIES, halt.signal).then(
      (result) => {
        if (result.kind === 'ok') {
          capabilities = 'done';
          return;
        }
        capabilities = result.kind === 'retry' ? 'pending' : 'refused';
        if (halt.signal.aborted) return;
        if (capabilities === 'refused') {
          io.stdout(
            'capabilities refused by HQ (not retried): the dashboard shows them as unknown\n',
          );
        } else if (!toldUnreported) {
          toldUnreported = true;
          io.stdout(
            'capabilities not reported yet (HQ not reachable); retried after reconnecting\n',
          );
        }
      },
    );
  };
  declare();

  let last = '';
  let unauthorized = false;
  let lastSend = '';
  const pipeline = runPipeline({
    paths,
    credentials,
    euid: io.euid,
    fetch: io.fetch,
    now: io.now,
    random: io.random ?? Math.random,
    stopSignal: halt.signal,
    ...(io.pollMs === undefined ? {} : { pollMs: io.pollMs }),
    report: (outcome) => {
      if (halt.signal.aborted) return;
      const line = describeSend(outcome);
      if (line !== lastSend) io.stdout(`${line}\n`);
      lastSend = line;
    },
    onError: (error) => {
      // Names only: a file path or an errno code, never event content.
      const name = error instanceof Error ? error.name : 'Error';
      const code = (error as NodeJS.ErrnoException).code ?? '';
      io.stdout(
        `sending paused after an unexpected error (${name}${code === '' ? '' : ` ${code}`}); retrying\n`,
      );
    },
  })
    .then((result) => {
      if (result === 'unauthorized') {
        unauthorized = true;
        if (last !== 'unauthorized') io.stdout(`${describe({ kind: 'unauthorized' })}\n`);
        last = 'unauthorized';
      }
    })
    // Whatever ends the pipeline (even an error at start-up) also ends the heartbeat: a Bridge
    // that reports "connected" while delivering nothing must not linger.
    .finally(() => halt.abort());
  const done = new Promise<void>((resolve) => {
    const loop = new HeartbeatLoop({
      send: async () => {
        const result = await heartbeat(io.fetch, credentials, halt.signal);
        // The connection no longer exists: same remedy as a revoked token.
        return result.kind === 'rejected' && result.status === 404
          ? { kind: 'unauthorized' }
          : result;
      },
      onState: (state) => {
        if (state.kind === 'connected') declare();
        // Print state changes only: a healthy Bridge does not log every heartbeat.
        if (state.kind !== last) io.stdout(`${describe(state)}\n`);
        last = state.kind;
        if (state.kind === 'unauthorized') {
          unauthorized = true;
          halt.abort();
        }
      },
      intervalMs: io.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT.intervalMs,
      maxBackoffMs: DEFAULT_HEARTBEAT.maxBackoffMs,
      now: io.now,
      random: io.random ?? Math.random,
      setTimer: io.setTimer ?? ((fn, ms) => setTimeout(fn, ms)),
      clearTimer: io.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)),
    });
    halt.signal.addEventListener(
      'abort',
      () => {
        loop.stop();
        resolve();
      },
      { once: true },
    );
    if (halt.signal.aborted) resolve();
    else loop.start();
  });
  await Promise.all([done, pipeline]);
  if (unauthorized) throw new Error('stopped: pair again to continue');
}

function status(io: CliIo): void {
  let paths = bridgePaths(io.env, io.userHome);
  io.stdout(`home: ${paths.home}\n`);
  try {
    paths = checkHome(paths, io.euid);
    io.stdout('directory: ok\n');
  } catch (error) {
    io.stdout(`directory: ${error instanceof Error ? error.message : String(error)}\n`);
    return;
  }
  const credentials = readCredentials(paths, io.euid);
  io.stdout(
    credentials === null
      ? 'pairing: not paired\n'
      : `pairing: connection ${credentials.connectionId} → ${credentials.apiUrl} (token expires ${credentials.tokenExpiresAt})\n`,
  );
  if (credentials !== null) {
    // Read-only: `run` may be appending to the same files right now.
    const outbox = Outbox.open(paths, io.euid, { readOnly: true });
    io.stdout(`outbox: ${outbox.peek().length} event(s) waiting\n`);
    const unknown = outbox.state().droppedUnknownSession ?? 0;
    if (unknown > 0) {
      io.stdout(`lost before first signal: ${unknown} hook signal(s) of sessions HQ never saw\n`);
    }
    io.stdout(`quarantined: ${quarantinedCount(paths)} event(s) refused by HQ (last 30 days)\n`);
    const script = io.hookScript ?? join(dirname(fileURLToPath(import.meta.url)), 'hook-bin.js');
    // An installed hook runs this file: without it every hook signal is lost (TD-011).
    io.stdout(
      `hook script: ${existsSync(script) ? script : `missing (${script}) — build the Bridge`}\n`,
    );
  }
}

function hookTarget(io: CliIo): HookTarget {
  const paths = checkHome(bridgePaths(io.env, io.userHome), io.euid);
  if (readCredentials(paths, io.euid) === null) {
    throw new Error('not paired: run `agent-hq-bridge pair` before installing the hook');
  }
  const script = io.hookScript ?? join(dirname(fileURLToPath(import.meta.url)), 'hook-bin.js');
  if (!existsSync(script)) {
    throw new Error(`hook script not found at ${script}: build the Bridge first (pnpm build)`);
  }
  const node = io.nodePath ?? process.execPath;
  const major = Number(/^v?(\d+)/.exec(process.version)?.[1] ?? '0');
  if (io.nodePath === undefined && major < 20) throw new Error('the hook needs Node 20 or newer');
  return { node, script, home: paths.home };
}

async function confirm(io: CliIo, yes: boolean): Promise<boolean> {
  if (yes) return true;
  const answer =
    (await io.readStdin('Apply this change? Type "yes" to continue: '))
      .split('\n')[0]
      ?.trim()
      .toLowerCase() ?? '';
  return answer === 'yes' || answer === 'y';
}

async function hooks(argv: string[], io: CliIo): Promise<void> {
  const [sub, ...rest] = argv;
  if (sub === 'print' && rest.length === 0) {
    io.stdout(`${snippet(hookTarget(io))}\n`);
    return;
  }
  if (sub !== 'install' && sub !== 'uninstall') throw new Error(USAGE);
  let values: { settings?: string; yes?: boolean };
  try {
    ({ values } = parseArgs({
      args: rest,
      options: { settings: { type: 'string' }, yes: { type: 'boolean' } },
      strict: true,
    }));
  } catch {
    throw new Error(USAGE);
  }
  if (values.settings === undefined || values.settings === '') {
    throw new Error('--settings <file> is required (the installer only writes files you name)');
  }
  const file = resolve(values.settings);
  if (isUserGlobal(file, io.userHome)) {
    throw new Error(
      'refusing to write your global Claude Code settings (~/.claude): run `agent-hq-bridge hooks print` and add the snippet yourself',
    );
  }
  const current = readSettings(file);
  if (sub === 'install') {
    const target = hookTarget(io);
    const { settings, added } = addHooks(current, target);
    const replaced = removeHooks(current).removed;
    io.stdout(
      `${file}: ${existsSync(file) ? '' : 'create the file and '}${replaced > 0 ? `replace ${replaced} existing Agent HQ hook(s) and ` : ''}add ${added} hook(s) (${HOOK_EVENTS.join(', ')})\n` +
        `  runs: ${target.node} ${target.script} --home ${target.home}\n` +
        '  other hooks and settings stay as they are (the file is rewritten with 2-space indentation)\n' +
        '  the node path is fixed: install again after removing or upgrading this Node version\n',
    );
    if (basename(file) === 'settings.json') {
      io.stdout(
        '  note: settings.json is usually committed; these absolute paths only work on this machine — prefer settings.local.json\n',
      );
    }
    if (globalHasOurHook(io.userHome)) {
      io.stdout(
        '  warning: your global ~/.claude/settings.json already runs the Agent HQ hook; with both, every signal is recorded twice\n',
      );
    }
    if (!(await confirm(io, values.yes === true))) {
      io.stdout('nothing changed\n');
      return;
    }
    const backup = writeSettings(file, settings, io.now());
    io.stdout(`installed${backup === null ? '' : ` (backup: ${backup})`}\n`);
    return;
  }
  const { settings, removed } = removeHooks(current);
  if (removed === 0) {
    io.stdout(`${file}: no Agent HQ hook to remove\n`);
    return;
  }
  io.stdout(`${file}: remove ${removed} Agent HQ hook(s); other hooks and settings stay\n`);
  if (!(await confirm(io, values.yes === true))) {
    io.stdout('nothing changed\n');
    return;
  }
  const backup = writeSettings(file, settings, io.now());
  io.stdout(`removed${backup === null ? '' : ` (backup: ${backup})`}\n`);
}

export async function runCli(argv: string[], io: CliIo): Promise<void> {
  const [command, ...rest] = argv;
  if (command === '--help' || command === 'help') {
    io.stdout(`${USAGE}\n`);
    return;
  }
  if (command === 'pair') return pair(rest, io);
  if (command === 'run' && rest.length === 0) return run(io);
  if (command === 'status' && rest.length === 0) return status(io);
  if (command === 'hooks') return hooks(rest, io);
  throw new Error(USAGE);
}

export { InsecurePathError };
