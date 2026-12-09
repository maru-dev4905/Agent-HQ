#!/usr/bin/env node
/**
 * `agent-hq-hook [--home <absolute Bridge home>]`. Installed in exec form (HQ-207): no shell,
 * so the parent process is Claude Code itself (ADR-0007 §9) and the home is fixed by the
 * installer instead of depending on the user's environment.
 *
 * Nothing static is imported: if the build is incomplete, the dynamic import fails inside
 * the try and the hook still ends quietly with 0 (no stack trace for the user to see).
 */

// Give up quietly well inside the tightest hook budget (SessionEnd, 1 s).
setTimeout(() => process.exit(0), 700).unref();

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const at = args.indexOf('--home');
  let env = process.env;
  if (at >= 0) {
    const home = args[at + 1];
    // A --home that is missing or relative is an installation error: write nothing.
    if (home === undefined || !home.startsWith('/')) return;
    env = { ...process.env, AGENT_HQ_BRIDGE_HOME: home };
  }
  const euid = process.geteuid?.();
  if (euid === undefined) return;
  const [{ homedir }, { runHook }] = await Promise.all([import('node:os'), import('./hook.js')]);
  await runHook({
    env,
    userHome: homedir(),
    euid,
    stdin: process.stdin,
    now: () => new Date(),
    hrtime: () => process.hrtime.bigint(),
    pid: process.pid,
    ppid: process.ppid,
  });
}

try {
  await main();
} catch {
  // Never disturb the agent: no output, exit 0 (ADR-0007 §9).
}
process.exitCode = 0;
