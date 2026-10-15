import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Installed-host harnesses must follow the approved manifest identity.
const manifest = JSON.parse(readFileSync(join(__dirname, '../..', 'package.json'), 'utf8'));
export const extensionId: string = `${manifest.publisher}.${manifest.name}`;
