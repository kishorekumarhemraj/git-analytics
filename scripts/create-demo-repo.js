import path from 'node:path';
import { DEMO_DIR } from '../server/config.js';
import { generateRichRepo } from '../server/demo-generator.js';

const target = process.argv[2] ? path.resolve(process.argv[2]) : DEMO_DIR;
generateRichRepo(target, { force: true });
console.log(`Created Git Analytics demo repository at: ${target}`);
