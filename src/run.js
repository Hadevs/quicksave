import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { onInterrupt } from './interrupt.js';
import { Problem } from './problem.js';

/**
 * @typedef {{ from?: string, to?: string, timeout?: number, env?: Record<string, string> }} Options
 * from: a file that becomes the input, to: a file that receives the output
 * @typedef {{ code: number, out: string, err: string }} Result
 */

/** Runs a program to its end. A code other than 0 is a normal result here. @param {string} program @param {string[]} args @param {Options} [options] @returns {Promise<Result>} */
export async function run(program, args, options = {}) {
  const input = options.from ? await open(options.from, 'r') : undefined;
  const output = options.to ? await open(options.to, 'w', 0o600) : undefined;
  try {
    return await new Promise((done, fail) => {
      const child = spawn(program, args, {
        stdio: [input ? input.fd : 'ignore', output ? output.fd : 'pipe', 'pipe'],
        env: options.env ? { ...process.env, ...options.env } : process.env,
        detached: process.platform !== 'win32', // Ctrl+C is for quicksave, which then decides
      });
      const forget = onInterrupt(() => child.kill('SIGKILL'));
      child.once('close', forget).once('error', forget);
      /** @type {Buffer[]} */ const out = [];
      /** @type {Buffer[]} */ const err = [];
      child.stdout?.on('data', (chunk) => out.push(chunk));
      child.stderr?.on('data', (chunk) => err.push(chunk));
      let late = false;
      const timer = setTimeout(() => {
        late = true;
        child.kill('SIGKILL');
      }, options.timeout ?? 120_000);
      child.on('error', (error) => {
        clearTimeout(timer);
        fail(/** @type {any} */ (error).code === 'ENOENT' ? new Problem(`${program} is not installed`) : error);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (late) fail(new Problem(`${[program, ...args.slice(0, 3)].join(' ')} did not finish in time`));
        else done({ code: code ?? 1, out: Buffer.concat(out).toString(), err: Buffer.concat(err).toString() });
      });
    });
  } finally {
    await input?.close();
    await output?.close();
  }
}

/** Like run, but the program has to succeed. @param {string} program @param {string[]} args @param {Options} [options] @returns {Promise<string>} its output */
export async function must(program, args, options) {
  const { code, out, err } = await run(program, args, options);
  if (code === 0) return out;
  const reason = (err.trim() || out.trim() || `exit code ${code}`).split('\n').slice(-3).join('\n');
  throw new Problem(`${[program, ...args.slice(0, 2)].join(' ')} failed: ${reason}`);
}
