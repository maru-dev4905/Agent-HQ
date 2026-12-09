import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCli, type CliIo } from './cli.js';
import { writeCredentials } from './credentials.js';
import { bridgePaths, ensureHome } from './home.js';
import { addHooks, HOOK_EVENTS, isOurs, isUserGlobal, removeHooks } from './hooks.js';

const euid = process.geteuid?.() ?? -1;
let root: string;
let out: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hq-hooks-'));
  chmodSync(root, 0o700);
  out = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const target = {
  node: '/usr/local/bin/node',
  script: '/repo/apps/bridge/dist/hook-bin.js',
  home: '/Users/me/.agent-hq/bridge',
};

/** Settings another tool already wrote (shapes as the global settings use them). */
const existing = () => ({
  permissions: { allow: ['Bash(ls:*)'] },
  hooks: {
    PreToolUse: [
      { matcher: 'Bash', hooks: [{ type: 'command', command: '/Applications/Orca.app/hook.sh' }] },
    ],
    Stop: [{ hooks: [{ type: 'command', command: 'iterm2-notify', timeout: 5 }] }],
  },
  env: { FOO: 'bar' },
});

describe('addHooks / removeHooks', () => {
  it('adds one hook per mapped event and keeps every other setting and hook', () => {
    const { settings, added } = addHooks(existing(), target);
    expect(added).toBe(HOOK_EVENTS.length);
    const hooks = settings['hooks'] as Record<string, unknown[]>;
    expect(Object.keys(hooks).sort()).toEqual([...HOOK_EVENTS].sort());
    expect(hooks['PreToolUse']?.[0]).toEqual(existing().hooks.PreToolUse[0]);
    expect(hooks['Stop']?.[0]).toEqual(existing().hooks.Stop[0]);
    expect(hooks['SessionEnd']).toEqual([
      {
        hooks: [
          {
            type: 'command',
            command: target.node,
            args: [target.script, '--home', target.home],
            timeout: 1,
          },
        ],
      },
    ]);
    expect(settings['permissions']).toEqual(existing().permissions);
    expect(settings['env']).toEqual(existing().env);
  });

  it('installing twice adds nothing; removing restores the original exactly', () => {
    const once = addHooks(existing(), target).settings;
    const twice = addHooks(once, target).settings;
    expect(twice).toEqual(once);
    const { settings, removed } = removeHooks(twice);
    expect(removed).toBe(HOOK_EVENTS.length);
    expect(settings).toEqual(existing());
  });

  it('removing from a file with only our hooks drops the hooks key', () => {
    const { settings } = removeHooks(addHooks({}, target).settings);
    expect(settings).toEqual({});
  });

  it('recognises only Agent HQ hooks', () => {
    expect(
      isOurs({ type: 'command', command: 'node', args: ['/x/hook-bin.js', '--home', '/h'] }),
    ).toBe(true);
    expect(isOurs({ type: 'command', command: '/Applications/Orca.app/hook.sh' })).toBe(false);
    expect(isOurs({ type: 'command', command: 'node', args: ['/x/other.js'] })).toBe(false);
  });
});

function io(extra: Partial<CliIo> = {}): CliIo {
  return {
    env: { AGENT_HQ_BRIDGE_HOME: join(root, 'home') },
    userHome: root,
    euid,
    stdout: (text) => out.push(text),
    readStdin: () => Promise.resolve('yes\n'),
    fetch: () => Promise.reject(new Error('no network')),
    now: () => new Date('2026-12-09T10:00:00.000Z'),
    stopSignal: new AbortController().signal,
    nodePath: '/usr/local/bin/node',
    hookScript: join(root, 'hook-bin.js'),
    ...extra,
  };
}

function paired(): void {
  const paths = ensureHome(bridgePaths({ AGENT_HQ_BRIDGE_HOME: join(root, 'home') }, root), euid);
  writeCredentials(paths, {
    apiUrl: 'http://127.0.0.1:4000',
    connectionId: 'c',
    workspaceId: 'local',
    token: 't',
    tokenExpiresAt: '2027-01-01T00:00:00.000Z',
  });
  writeFileSync(join(root, 'hook-bin.js'), '// built hook');
}

describe('agent-hq-bridge hooks (HQ-207)', () => {
  const settingsFile = () => join(root, 'project', '.claude', 'settings.local.json');

  beforeEach(() => mkdirSync(join(root, 'project', '.claude'), { recursive: true }));

  it('installs into the named file after confirmation, with a backup, keeping other hooks', async () => {
    paired();
    writeFileSync(settingsFile(), JSON.stringify(existing(), null, 2), { mode: 0o644 });
    await runCli(['hooks', 'install', '--settings', settingsFile()], io());
    const written = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Record<string, unknown>;
    expect(removeHooks(written).settings).toEqual(existing());
    expect(out.join('')).toMatch(/add 13 hook\(s\)/);
    const backups = readdirSync(join(root, 'project', '.claude')).filter((n) =>
      n.includes('agent-hq-backup'),
    );
    expect(backups).toHaveLength(1);
    expect(
      JSON.parse(readFileSync(join(root, 'project', '.claude', backups[0] ?? ''), 'utf8')),
    ).toEqual(existing());
  });

  it('changes nothing when the user does not confirm', async () => {
    paired();
    writeFileSync(settingsFile(), JSON.stringify(existing()));
    const before = readFileSync(settingsFile(), 'utf8');
    await runCli(
      ['hooks', 'install', '--settings', settingsFile()],
      io({ readStdin: () => Promise.resolve('no\n') }),
    );
    expect(readFileSync(settingsFile(), 'utf8')).toBe(before);
    expect(out.join('')).toContain('nothing changed');
  });

  it('creates the file when missing and uninstalls only our hooks', async () => {
    paired();
    await runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io());
    expect(existsSync(settingsFile())).toBe(true);
    await runCli(['hooks', 'uninstall', '--settings', settingsFile(), '--yes'], io());
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({});
    out = [];
    await runCli(['hooks', 'uninstall', '--settings', settingsFile(), '--yes'], io());
    expect(out.join('')).toContain('no Agent HQ hook to remove');
  });

  it('refuses the user global settings and prints the snippet instead', async () => {
    paired();
    mkdirSync(join(root, '.claude'), { recursive: true });
    await expect(
      runCli(
        ['hooks', 'install', '--settings', join(root, '.claude', 'settings.json'), '--yes'],
        io(),
      ),
    ).rejects.toThrow(/refusing to write your global Claude Code settings/);
    expect(existsSync(join(root, '.claude', 'settings.json'))).toBe(false);
    await runCli(['hooks', 'print'], io());
    expect(JSON.parse(out.join(''))).toHaveProperty(['hooks', 'PreToolUse']);
  });

  it('refuses the global directory however it is spelled or reached', () => {
    mkdirSync(join(root, '.claude'), { recursive: true });
    expect(isUserGlobal(join(root, '.CLAUDE', 'settings.json'), root, 'darwin')).toBe(true);
    expect(isUserGlobal(join(root, '.claude', '..', '.claude', 'settings.json'), root)).toBe(true);
    symlinkSync(join(root, '.claude'), join(root, 'project', 'linked'));
    expect(isUserGlobal(join(root, 'project', 'linked', 'settings.json'), root)).toBe(true);
    expect(isUserGlobal(settingsFile(), root)).toBe(false);
  });

  it('warns when the global settings already run the hook', async () => {
    paired();
    mkdirSync(join(root, '.claude'), { recursive: true });
    writeFileSync(
      join(root, '.claude', 'settings.json'),
      JSON.stringify(addHooks({}, target).settings),
    );
    await runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io());
    expect(out.join('')).toMatch(/already runs the Agent HQ hook/);
  });

  it('keeps the original file mode exactly', async () => {
    paired();
    writeFileSync(settingsFile(), '{}', { mode: 0o664 });
    chmodSync(settingsFile(), 0o664);
    await runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io());
    expect(statSync(settingsFile()).mode & 0o777).toBe(0o664);
  });

  it('refuses before pairing, without a built hook, on invalid JSON and on a symlinked file', async () => {
    await expect(
      runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io()),
    ).rejects.toThrow();
    paired();
    rmSync(join(root, 'hook-bin.js'));
    await expect(
      runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io()),
    ).rejects.toThrow(/build the Bridge/);
    writeFileSync(join(root, 'hook-bin.js'), '// built hook');
    writeFileSync(settingsFile(), '{ broken');
    await expect(
      runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io()),
    ).rejects.toThrow(/not valid JSON/);
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{ broken');
    rmSync(settingsFile());
    writeFileSync(join(root, 'elsewhere.json'), '{}');
    symlinkSync(join(root, 'elsewhere.json'), settingsFile());
    await expect(
      runCli(['hooks', 'install', '--settings', settingsFile(), '--yes'], io()),
    ).rejects.toThrow(/not a regular file/);
  });

  it('requires --settings', async () => {
    await expect(runCli(['hooks', 'install'], io())).rejects.toThrow(
      /--settings <file> is required/,
    );
  });
});
