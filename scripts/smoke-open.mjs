// Smoke test for opening the browser and detecting the editor on each OS (run after `npm run build`).
// Nothing really opens: stand-ins for the OS's own commands record the URL they get.
// Usage: node scripts/smoke-open.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCommands } from '../dist/open.js';
import { resolveProjectRoot } from '../dist/files.js';
import { currentEditor, editorChoices, findEditors, installedEditors, setEditor, windowsPath } from '../dist/editor.js';

let failed = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || !detail ? '' : `  (${detail})`}`);
  if (!ok) failed++;
};
const URL_ = 'http://127.0.0.1:1234/d/x?t=a&b=1';
const names = (...a) => openCommands(URL_, ...a).map(([cmd]) => cmd).join();
const X = { DISPLAY: ':0' };

check('windows: rundll32', names('win32', {}, false) === 'rundll32');
check('macOS: open', names('darwin', {}, false) === 'open');
check('linux, X11 or Wayland: xdg-open, then gio', names('linux', X, false) === 'xdg-open,gio' && names('linux', { WAYLAND_DISPLAY: 'wayland-0' }, false) === 'xdg-open,gio');
check('linux without a desktop: nothing to run', names('linux', {}, false) === '');
check('a remote VS Code terminal: its helper', names('linux', { BROWSER: '/srv/bin/browser.sh' }, false) === '/srv/bin/browser.sh');
check('$BROWSER with arguments is left to xdg-open', names('linux', { ...X, BROWSER: 'firefox %s' }, false) === 'xdg-open,gio');
check('WSL: the Windows browser', names('linux', {}, true) === 'wslview,rundll32.exe');
check('the URL is one plain argument everywhere', ['win32', 'darwin', 'linux'].every((p) => openCommands(URL_, p, X, false).every(([, args]) => args.at(-1) === URL_)));

if (process.platform !== 'win32') {
  const dir = mkdtempSync(join(tmpdir(), 'reasonboard-open-'));
  const log = join(dir, 'log');
  const stub = (name, code) => {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit ${code}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  const child = `const { tryOpenBrowser } = await import(${JSON.stringify(new URL('../dist/open.js', import.meta.url).href)});
    const { currentEditor } = await import(${JSON.stringify(new URL('../dist/editor.js', import.meta.url).href)});
    tryOpenBrowser(${JSON.stringify(URL_)}); setTimeout(() => console.log(currentEditor().id), 1500);`;
  const run = (env) => {
    rmSync(log, { force: true });
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { env: { HOME: homedir(), PATH: `${dir}:/usr/bin:/bin`, ...env }, encoding: 'utf8', timeout: 20_000 });
    return { lines: existsSync(log) ? readFileSync(log, 'utf8').trim() : '', out: r.stdout.trim(), err: r.stderr };
  };
  for (const c of ['open', 'xdg-open', 'gio', 'wslview']) stub(c, 0);
  const wsl = process.platform === 'linux' && /microsoft/i.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
  const first = process.platform === 'darwin' ? 'open' : wsl ? 'wslview' : 'xdg-open';
  const ok = run(X);
  check(`really runs ${first}, once, with the whole URL`, ok.lines === `${first} ${URL_}`, ok.lines + ok.err);

  if (process.platform === 'linux') {
    if (!wsl) {
      stub('xdg-open', 3);
      const next = run(X);
      check('xdg-open fails: gio is tried', next.lines === `xdg-open ${URL_}\ngio open ${URL_}`, next.lines);
      stub('xdg-open', 0);
    }
    // The client keeps its display and editor variables to itself, as the MCP SDK does.
    const client = `const r = require('node:child_process').spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(child)}], { env: { HOME: process.env.HOME, PATH: process.env.PATH }, encoding: 'utf8' }); process.stdout.write(r.stdout); process.stderr.write(r.stderr);`;
    rmSync(log, { force: true });
    const r = spawnSync(process.execPath, ['-e', client], { env: { HOME: homedir(), PATH: `${dir}:/usr/bin:/bin`, WAYLAND_DISPLAY: 'wayland-9', TERM_PROGRAM: 'zed' }, encoding: 'utf8', timeout: 20_000 });
    check('a client that passes few variables: the browser still opens', existsSync(log) && readFileSync(log, 'utf8').includes(URL_), r.stderr);
    check('...and the editor is still detected', r.stdout.trim() === 'zed', r.stdout + r.stderr);
  }
  rmSync(dir, { recursive: true, force: true });
}

// ---------- the editors on this computer ----------
const REG = {
  zed: String.raw`(Predeterminado)    REG_SZ    "C:\Apps\Zed.exe" "%1"`,
  vscode: String.raw`(Default)    REG_EXPAND_SZ    C:\My Apps\Code.exe --open-url -- "%1"`,
  cursor: String.raw`(Default)    REG_SZ    "C:\Gone\Cursor.exe" "%1"`,
  windsurf: '(Default)    REG_SZ    "C:\\Users\\Jos\uFFFD\\Windsurf.exe" "%1"',
  goland: '(Default)    REG_SZ    (value not set)',
};
const asked = [];
const reg = async (cmd, args) => (asked.push([cmd, args]), REG[args[1].split('\\')[1]] ? `\r\nHKEY_CLASSES_ROOT\r\n    ${REG[args[1].split('\\')[1]]}\r\n\r\n` : '');
const win = await installedEditors('win32', { run: reg, exists: (p) => ['C:\\Apps\\Zed.exe', 'C:\\My Apps\\Code.exe'].includes(p) });
check('windows: the registered editors whose program is still there', win.join() === 'zed,vscode,windsurf', win.join());
check('...asked to the registry only', asked.length === 11 && asked.every(([cmd, args]) => cmd.endsWith('reg.exe') && args[0] === 'query'));
const xdg = async (cmd, args) => (cmd === 'xdg-mime' && args[2] === 'x-scheme-handler/zed' ? 'dev.zed.Zed.desktop\n' : args[2] === 'x-scheme-handler/idea' ? 'jetbrains-idea.desktop\n' : '\n');
check('linux: the editors with an app for their links', (await installedEditors('linux', { run: xdg, wsl: false })).join() === 'zed,idea');
check('linux without xdg-mime: none', (await installedEditors('linux', { run: async () => '', wsl: false })).length === 0);
const mnt = (p) => p.replace(/^C:/, '/mnt/c').replaceAll('\\', '/');
const wslRun = async (cmd, args) => (cmd === 'wslpath' ? `${mnt(args[1])}\n` : cmd === '/mnt/c/Windows/System32/reg.exe' ? reg(cmd, args) : '');
const onWsl = await installedEditors('linux', { run: wslRun, wsl: true, exists: (p) => p === '/mnt/c/Apps/Zed.exe' || p === '/mnt/c/My Apps/Code.exe' });
check('WSL: the editors on Windows that open a WSL path', onWsl.join() === 'zed,vscode', onWsl.join());
check('WSL without its Windows commands: none', (await installedEditors('linux', { run: async () => '', wsl: true })).length === 0);
// With a real WSL on this Windows computer, its real commands.
const inWsl = (cmd, args) => execFileSync('wsl.exe', ['--exec', cmd, ...args], { encoding: 'utf8', timeout: 20_000, stdio: ['ignore', 'pipe', 'ignore'] });
let hasWsl = false;
try {
  hasWsl = process.platform === 'win32' && inWsl('wslpath', ['-m', '/']).includes('wsl');
} catch {
  /* no WSL here, or no distribution with wslpath */
}
if (hasWsl) {
  const ask = async (cmd, args) => {
    try {
      return inWsl(cmd, args);
    } catch {
      return '';
    }
  };
  const there = (p) => { try { inWsl('test', ['-e', p]); return true; } catch { return false; } };
  const [seen, onWindows] = [await installedEditors('linux', { run: ask, wsl: true, exists: there }), await installedEditors('win32')];
  check('real WSL: the same editors as on Windows', seen.join() === onWindows.filter((e) => ['zed', 'vscode', 'cursor'].includes(e)).join(), `${seen} / ${onWindows}`);
  const [linux, drive] = [await windowsPath('/etc', ask), await windowsPath('/mnt/c/Windows', ask)];
  check('real WSL: project folders as Windows sees them', /^\/\/wsl(\.localhost|\$)\/[^/]+\/etc$/.test(linux) && drive === 'C:/Windows', `${linux} ${drive}`);
} else console.log('      no WSL to try here');
const apps = mkdtempSync(join(tmpdir(), 'reasonboard-apps-'));
for (const a of ['Zed.app', 'Visual Studio Code - Insiders.app', 'IntelliJ IDEA CE.app', 'PyCharm Professional Edition.app', 'Safari.app']) mkdirSync(join(apps, a));
check('macOS: the apps by name, in every folder there is', (await installedEditors('darwin', { appFolders: [join(apps, 'missing'), apps] })).join() === 'zed,idea,pycharm');
rmSync(apps, { recursive: true, force: true });
const real = await installedEditors(process.platform);
check('a real search on this computer ends well', Array.isArray(real));
console.log(`      found here: ${real.join(', ') || 'none'}`);

for (const v of ['REASONBOARD_EDITOR', 'ZED_TERM', 'TERM_PROGRAM', 'TERMINAL_EMULATOR']) delete process.env[v];
if (process.platform !== 'linux') { // there, the terminal's variables also come from the parent processes
  let changes = 0;
  const find = (...ids) => findEditors(() => changes++, undefined, async () => ids);
  check('before the search ends, the page gets no list', editorChoices() === undefined && currentEditor().id === 'vscode');
  await find('zed', 'webstorm');
  check('then it gets what was found, and links open in one of them', editorChoices().join() === 'zed,webstorm' && currentEditor().id === 'zed' && changes === 1);
  await find('zed', 'webstorm');
  check('the same result again changes nothing', changes === 1);
  process.env.TERMINAL_EMULATOR = 'JetBrains-JediTerm';
  check('a JetBrains terminal: the JetBrains IDE that is installed', currentEditor().id === 'webstorm');
  delete process.env.TERMINAL_EMULATOR;
  process.env.REASONBOARD_EDITOR = 'rider';
  check('REASONBOARD_EDITOR is listed even if it was not found', editorChoices().join() === 'zed,webstorm,rider' && currentEditor().id === 'rider');
  delete process.env.REASONBOARD_EDITOR;
  await findEditors(() => changes++, undefined, async () => { throw new Error('no'); });
  check('nothing found, or the search fails: an empty list', editorChoices().length === 0 && currentEditor().id === 'vscode');
  await find('zed', 'vscode');
  check('VS Code first when it is there', currentEditor().id === 'vscode');
  setEditor('zed');
  check('the choice on the page wins', currentEditor().id === 'zed');
}

// The home folder is not a project. Only Windows and macOS ignore case when they compare paths.
const upper = await resolveProjectRoot(homedir().toUpperCase());
check('the home folder in another case', !upper.ok && (process.platform === 'linux' ? homedir().toUpperCase() === homedir() || upper.error.includes('does not exist') : upper.error.includes('home folder')), upper.error);

console.log(failed ? `\n${failed} FAILED` : '\nall passed');
process.exit(failed ? 1 : 0);
