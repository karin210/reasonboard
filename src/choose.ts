// Picking several things from a list in the terminal: checkboxes, all checked, where the terminal can redraw and read
// single keys. Anywhere else, a numbered list, and the developer types the ones they want.
import { emitKeypressEvents, type Key } from 'node:readline';
import { createInterface } from 'node:readline/promises';

export interface Choice {
  name: string;
  does: string; // what happens if it is picked
}
export interface Screen {
  input: NodeJS.ReadableStream & { isTTY?: boolean; setRawMode?: (on: boolean) => unknown };
  output: NodeJS.WritableStream & { isTTY?: boolean; columns?: number; rows?: number };
  env: NodeJS.ProcessEnv;
}
/** The positions picked. None: they cancelled, or want none. */
export type Choose = (question: string, choices: Choice[]) => Promise<number[]>;

const AROUND = 6; // lines besides the choices

/** Can this terminal show checkboxes? Not without single keys and a cursor that moves, nor if the list doesn't fit. */
export const hasCheckboxes = ({ input, output, env }: Screen, choices: number): boolean =>
  !!input.isTTY && !!output.isTTY && typeof input.setRawMode === 'function' && env.TERM !== 'dumb' && (output.rows || 24) >= choices + AROUND;

export const chooser = (screen: Screen = { input: process.stdin, output: process.stdout, env: process.env }): Choose =>
  (question, choices) => (hasCheckboxes(screen, choices.length) ? checkboxes : numbers)(screen, question, choices);

const widest = (choices: Choice[]) => Math.max(...choices.map((c) => c.name.length)) + 2;

function checkboxes({ input, output }: Screen, question: string, choices: Choice[]): Promise<number[]> {
  const on = choices.map(() => true);
  const width = widest(choices);
  let at = 0;
  let drawn = 0;
  const draw = (done = false) => {
    const count = on.filter(Boolean).length;
    const rows = choices.map((c, i) => `${!done && i === at ? '>' : ' '} [${on[i] ? 'x' : ' '}] ${c.name.padEnd(width)}${on[i] ? c.does : 'leave as it is'}`);
    const enter = count ? `Enter: continue with ${count === choices.length ? `all ${count}` : `${count} of ${choices.length}`}` : 'Enter: change nothing';
    const lines = [question, '', ...rows, ...(done ? [] : ['', 'Up/Down: move   Space: check or uncheck   A: all or none', `${enter}   Esc: cancel`])];
    // a line that wraps would take two rows, and the next redraw would start in the wrong place
    const fit = lines.map((l) => (l.length < (output.columns || 80) ? l : `${l.slice(0, (output.columns || 80) - 4)}...`));
    output.write(`${drawn ? `\x1b[${drawn}A\r\x1b[J` : ''}${fit.join('\n')}\n`);
    drawn = fit.length;
  };
  return new Promise((resolve) => {
    const end = (picked: number[]) => {
      input.off('keypress', press);
      input.off('end', cancel);
      input.setRawMode!(false);
      input.pause();
      draw(true);
      output.write('\x1b[?25h');
      resolve(picked);
    };
    const cancel = () => {
      on.fill(false);
      end([]);
    };
    const press = (_: string | undefined, key: Key) => {
      if (key.name === 'escape' || key.name === 'q' || (key.ctrl && (key.name === 'c' || key.name === 'd'))) return cancel();
      if (key.name === 'return' || key.name === 'enter') return end(on.flatMap((yes, i) => (yes ? [i] : [])));
      if (key.name === 'up' || key.name === 'k') at = (at + choices.length - 1) % choices.length;
      else if (key.name === 'down' || key.name === 'j') at = (at + 1) % choices.length;
      else if (key.name === 'space') on[at] = !on[at];
      else if (key.name === 'a') on.fill(!on.every(Boolean));
      else return;
      draw();
    };
    emitKeypressEvents(input);
    input.setRawMode!(true);
    input.on('keypress', press);
    input.on('end', cancel);
    input.resume();
    output.write('\x1b[?25l'); // the ">" is the cursor
    draw();
  });
}

/** What they typed: positions in order, or the part that isn't one of the choices. */
export function parseNumbers(text: string, count: number): number[] | string {
  const words = text.trim().toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (words.length === 1 && words[0] === 'all') return Array.from({ length: count }, (_, i) => i);
  const wrong = words.find((w) => !/^\d+$/.test(w) || Number(w) < 1 || Number(w) > count);
  return wrong ?? [...new Set(words.map((w) => Number(w) - 1))].sort((a, b) => a - b);
}

async function numbers({ input, output }: Screen, question: string, choices: Choice[]): Promise<number[]> {
  const width = widest(choices);
  output.write(`${question}\n\n${choices.map((c, i) => `  ${String(i + 1).padStart(String(choices.length).length)}. ${c.name.padEnd(width)}${c.does}`).join('\n')}\n`);
  const rl = createInterface({ input, output });
  const closed = new Promise<string>((resolve) => rl.once('close', () => resolve('')));
  try {
    for (;;) {
      const picked = parseNumbers(await Promise.race([rl.question('\nType the numbers of the ones you want, like 1 3, or "all". Enter alone changes nothing: '), closed]), choices.length);
      if (typeof picked !== 'string') return picked;
      output.write(`"${picked}" is not in the list: use numbers from 1 to ${choices.length}.\n`);
    }
  } finally {
    rl.close();
  }
}
