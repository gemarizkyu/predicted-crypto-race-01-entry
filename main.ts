// Calm Current Crypto — sandbox entrypoint (program/v1, Node 22, stdlib only).
// The make.fun sandbox is offline with env_secrets: false, so this program does
// exactly one thing: copy the bind-by-receipt file PREDICTED.json from the
// repository root (/bot) to /output/PREDICTED.json, byte for byte.
// All live paper trading happens outside the sandbox in node/bot.mjs.

import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const source = join(botDir, 'PREDICTED.json');
const target = join(outputDir, 'PREDICTED.json');

mkdirSync(outputDir, { recursive: true });
copyFileSync(source, target);

const bytes = statSync(target).size;
if (bytes === 0 || bytes > 16384) {
  console.error(`PREDICTED.json has an unexpected size: ${bytes} bytes`);
  process.exit(1);
}
console.log(`copied PREDICTED.json (${bytes} bytes) to ${target}`);
