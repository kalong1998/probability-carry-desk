// Probability Carry Desk - sandbox entrypoint for
// predicted-predictions-week-01. The live bot (bot.mjs) trades on
// predicted.gg from our own machine; this program only has to hand
// the signed bind receipt to the grader, offline and deterministically.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const entryDir = dirname(fileURLToPath(import.meta.url));
const receiptPath = join(entryDir, 'PREDICTED.json');
const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

if (!existsSync(receiptPath)) {
  console.error('PREDICTED.json is missing beside main.ts');
  process.exit(1);
}

// Fail loudly on a corrupt receipt instead of shipping it to the grader.
const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
if (!receipt.handle || !receipt.order || !receipt.receipt?.signature) {
  console.error('PREDICTED.json is missing handle, order, or receipt');
  process.exit(1);
}

mkdirSync(outputDir, { recursive: true });
copyFileSync(receiptPath, join(outputDir, 'PREDICTED.json'));
console.log('PREDICTED.json copied to the output directory');
