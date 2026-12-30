// Which editor "open in editor" links target. Resolution order:
//   1. the choice made in the page's "Linked editor" picker (kept for this MCP process)
//   2. REASONBOARD_EDITOR (set it in the MCP registration to make a choice permanent)
//   3. detection from the environment (terminal inside VS Code, Cursor, Zed, JetBrains…)
//   4. VS Code, or the first editor found if VS Code isn't installed
// The picker lists only the editors found on this computer (`findEditors`), and the page hides it until that is known.
// The page builds the actual links (zed://file/…, vscode://file/…): see EDITORS in ui/shared.js.

import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isWsl, sessionEnv } from './open.js';

export const EDITOR_IDS = ['zed', 'vscode', 'cursor', 'windsurf', 'vscodium', 'idea', 'webstorm', 'pycharm', 'phpstorm', 'goland', 'rider'] as const;
export type EditorId = (typeof EDITOR_IDS)[number];

const JETBRAINS: readonly EditorId[] = ['idea', 'webstorm', 'pycharm', 'phpstorm', 'goland', 'rider'];

const WSL_EDITORS: readonly EditorId[] = ['zed', 'vscode', 'cursor'];

export const isEditorId = (v: unknown): v is EditorId => typeof v === 'string' && (EDITOR_IDS as readonly string[]).includes(v);

let chosen: EditorId | undefined;
let installed: EditorId[] | undefined; // unset until the first search ends

export function setEditor(id: EditorId): void {
  chosen = id;
}

export function currentEditor(): { id: EditorId; source: 'picker' | 'env' | 'detected' | 'default' } {
  if (chosen) return { id: chosen, source: 'picker' };
  const env = process.env.REASONBOARD_EDITOR?.trim().toLowerCase();
  if (isEditorId(env)) return { id: env, source: 'env' };
  const detected = detect();
  if (detected) return { id: detected, source: 'detected' };
  return { id: !installed?.length || installed.includes('vscode') ? 'vscode' : installed[0]!, source: 'default' };
}

/** What the picker offers: the editors found, and the one in use if there is a reason for it. Undefined while searching. */
export function editorChoices(): EditorId[] | undefined {
  if (!installed) return undefined;
  const { id, source } = currentEditor();
  return EDITOR_IDS.filter((e) => installed!.includes(e) || (e === id && source !== 'default'));
}

// ---------- the editors on this computer ----------
// A link opens only if the OS has an app for its scheme (zed://, vscode://…, the same words as the ids), so on Windows
// and Linux that is what is looked up. macOS has no command for it: there, the apps are looked for by name.
const MAC_APPS: Record<EditorId, RegExp> = {
  zed: /^Zed( Preview)?\.app$/,
  vscode: /^Visual Studio Code( \d+)?\.app$/,
  cursor: /^Cursor\.app$/,
  windsurf: /^Windsurf\.app$/,
  vscodium: /^VSCodium\.app$/,
  idea: /^IntelliJ IDEA.*\.app$/,
  webstorm: /^WebStorm.*\.app$/,
  pycharm: /^PyCharm.*\.app$/,
  phpstorm: /^PhpStorm.*\.app$/,
  goland: /^GoLand.*\.app$/,
  rider: /^(JetBrains )?Rider.*\.app$/,
};

type Run = (cmd: string, args: string[]) => Promise<string>; // what it printed; '' if it failed
const run: Run = (cmd, args) =>
  new Promise((resolve) => {
    try {
      execFile(cmd, args, { env: sessionEnv(), timeout: 5_000, windowsHide: true }, (error, out) => resolve(error ? '' : out));
    } catch {
      resolve('');
    }
  });

/** The program in what `reg query` prints. The value's name is in the language of Windows, its type isn't. */
function registeredProgram(out: string): string | undefined {
  const command = /\sREG_(?:EXPAND_)?SZ\s+(.+)/.exec(out)?.[1]?.trim();
  const program = command && (/^"([^"]+)"/.exec(command)?.[1] ?? /^.+?\.exe\b/i.exec(command)?.[0]);
  return program?.replace(/%([^%]+)%/g, (all, name: string) => process.env[name] ?? all);
}

/** The project's folder as Windows sees it from WSL: //wsl.localhost/Ubuntu/home/…, or C:/… for /mnt/c/…. */
export const windowsPath = async (root: string, ask: Run = run) => (await ask('wslpath', ['-m', root])).trim();

const windowsRoots = new Map<string, string>();
/** Where editor links look for the project. */
export const linkRoot = (root: string) => windowsRoots.get(root) ?? root.replace(/\\/g, '/');

export async function installedEditors(
  platform: NodeJS.Platform,
  o: { run?: Run; exists?: (path: string) => boolean; wsl?: boolean; appFolders?: string[] } = {}
): Promise<EditorId[]> {
  const ask = o.run ?? run;
  const exists = o.exists ?? existsSync;
  const keep = async (has: (id: EditorId) => Promise<boolean>) => {
    // One at a time: starting a process holds up the server for a few ms, and it is opening the page meanwhile.
    const found: EditorId[] = [];
    for (const id of EDITOR_IDS) if (await has(id)) found.push(id);
    return found;
  };
  const registered = (reg: string, there: (program: string) => Promise<boolean> | boolean) =>
    keep(async (id) => {
      const program = registeredProgram(await ask(reg, ['query', `HKCR\\${id}\\shell\\open\\command`, '/ve']));
      // An uninstalled editor can leave its scheme behind. A path reg.exe printed in another encoding can't be checked.
      return !!program && (/[\uFFFD%]/.test(program) || (await there(program)));
    });
  if (platform === 'win32') return registered(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe'), exists);
  if (platform === 'darwin') {
    const folders = o.appFolders ?? ['/Applications', join(homedir(), 'Applications')].flatMap((f) => [f, join(f, 'JetBrains Toolbox')]);
    const apps = (await Promise.all(folders.map((f) => readdir(f).catch(() => [])))).flat();
    return keep(async (id) => apps.some((app) => MAC_APPS[id].test(app)));
  }
  // On WSL the page is in a Windows browser, so the editors are the ones on Windows. Only those known to open a WSL path.
  if (o.wsl ?? isWsl()) {
    const here = async (path: string) => (await ask('wslpath', ['-u', path])).trim();
    const reg = await here('C:\\Windows\\System32\\reg.exe');
    if (!reg) return [];
    const found = await registered(reg, async (program) => exists(await here(program)));
    return found.filter((id) => WSL_EDITORS.includes(id));
  }
  return keep(async (id) => (await ask('xdg-mime', ['query', 'default', `x-scheme-handler/${id}`])).trim() !== '');
}

/** Look for the editors, without holding anything up: each new decision does, so one installed meanwhile shows. */
export async function findEditors(changed: () => void, root?: string, search = () => installedEditors(process.platform)): Promise<void> {
  const [found, onWindows] = await Promise.all([search().catch(() => []), root && isWsl() && !windowsRoots.has(root) ? windowsPath(root) : '']);
  if (root && onWindows) windowsRoots.set(root, onWindows);
  else if (installed && found.join() === installed.join()) return;
  installed = found;
  changed();
}

function detect(): EditorId | undefined {
  const e = sessionEnv();
  if (e.ZED_TERM || e.TERM_PROGRAM === 'zed') return 'zed';
  // Every JetBrains IDE says the same: the first one found here, or IntelliJ IDEA.
  if (e.TERMINAL_EMULATOR === 'JetBrains-JediTerm') return installed?.find((id) => JETBRAINS.includes(id)) ?? 'idea';
  if (e.TERM_PROGRAM === 'vscode') {
    // VS Code forks report TERM_PROGRAM=vscode too; their install paths give them away.
    const hints = `${e.VSCODE_GIT_ASKPASS_NODE ?? ''} ${e.VSCODE_IPC_HOOK_CLI ?? ''} ${e.GIT_ASKPASS ?? ''}`.toLowerCase();
    if (e.CURSOR_TRACE_ID || hints.includes('cursor')) return 'cursor';
    if (hints.includes('windsurf')) return 'windsurf';
    if (hints.includes('vscodium')) return 'vscodium';
    return 'vscode';
  }
  return undefined;
}
