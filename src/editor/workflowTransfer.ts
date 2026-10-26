import { open, writeFile } from 'node:fs/promises';
import { validateWorkflow } from '../workflows/validation';
import { WorkflowDefinition } from '../workflows/types';
import { isReleasePipelineInput, ReleasePipeline, validateReleasePipeline } from '../workflows/releasePipeline';

/** Device workflows (versions 1 and 2) or a release pipeline (version 3). */
export type TransferableWorkflow = WorkflowDefinition | ReleasePipeline;
const validateAny = (input: unknown): TransferableWorkflow => isReleasePipelineInput(input) ? validateReleasePipeline(input) : validateWorkflow(input);

export function encodeWorkflow(input: unknown): string { return JSON.stringify(validateAny(input), null, 2) + '\n'; }
export function decodeWorkflow(text: string): TransferableWorkflow {
  if (Buffer.byteLength(text, 'utf8') > 64 * 1024) throw new Error('Workflow JSON must be at most 64 KiB.');
  try { return validateAny(JSON.parse(text)); } catch (error) { throw new Error(`Cannot import workflow: ${error instanceof Error ? error.message : String(error)}`); }
}
export async function readWorkflow(filePath: string): Promise<TransferableWorkflow> {
  const file = await open(filePath, 'r');
  try {
    const stat = await file.stat(); if (!stat.isFile() || stat.size > 64 * 1024) throw new Error('Choose a local JSON file of at most 64 KiB.');
    const buffer = Buffer.alloc(64 * 1024 + 1); let length = 0;
    while (length < buffer.length) { const result = await file.read(buffer, length, buffer.length - length, null); if (!result.bytesRead) break; length += result.bytesRead; }
    if (length > 64 * 1024) throw new Error('Workflow JSON must be at most 64 KiB.');
    return decodeWorkflow(buffer.subarray(0, length).toString('utf8'));
  } finally { await file.close(); }
}
export async function writeWorkflow(filePath: string, input: unknown): Promise<void> {
  await writeFile(filePath, encodeWorkflow(input), { flag: 'wx' }).catch(error => { if (error.code === 'EEXIST') throw new Error('That export file already exists. Choose a new filename.'); throw error; });
}
