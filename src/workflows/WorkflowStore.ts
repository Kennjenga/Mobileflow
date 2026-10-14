import { builtinWorkflows } from './builtins';
import { WorkflowDefinition } from './types';
import { validateWorkflow } from './validation';
import { createHash, randomUUID } from 'node:crypto';

export function workflowFingerprint(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(validateWorkflow(input))).digest('hex');
}

export interface WorkflowPersistence { get(): unknown; set(value: WorkflowDefinition[]): PromiseLike<void> }
export class WorkflowStore {
  private pending: Promise<unknown> = Promise.resolve();
  constructor(private readonly persistence: WorkflowPersistence, private readonly iosPersistence?: WorkflowPersistence) {}
  list(): WorkflowDefinition[] {
    const read = (storage: WorkflowPersistence | undefined, version: 1 | 2): WorkflowDefinition[] => {
      const saved = storage?.get(); if (saved === undefined) return [];
      if (!Array.isArray(saved) || saved.length > 100) throw new Error('Saved workflows are invalid. Restore a valid workflow store before saving more.');
      const items = saved.map(validateWorkflow);
      if (items.some(item => item.version !== version)) throw new Error('Saved workflows are in the wrong platform store. No migration was performed.');
      return items;
    };
    const items = [...read(this.persistence, 1), ...read(this.iosPersistence, 2)];
    if (new Set(items.map(item => item.id)).size !== items.length || items.some(item => builtinWorkflows.some(builtin => builtin.id === item.id))) throw new Error('Saved workflow ids conflict.');
    return items;
  }
  private async write(workflow: WorkflowDefinition, items: WorkflowDefinition[]): Promise<void> {
    const storage = workflow.version === 1 ? this.persistence : this.iosPersistence;
    if (!storage) throw new Error('iOS workflow storage is unavailable. Enable the updated host storage before saving.');
    await storage.set(items.filter(item => item.version === workflow.version));
  }
  save(input: unknown): Promise<void> {
    const workflow = validateWorkflow(input);
    if (builtinWorkflows.some(item => item.id === workflow.id)) throw new Error('Choose an id different from a built-in workflow.');
    const operation = this.pending.then(async () => {
      const items = this.list();
      if (items.some(item => item.id === workflow.id)) throw new Error('This workflow id already exists. Choose a new id; saved workflows are never overwritten.');
      if (items.filter(item => item.version === workflow.version).length >= 100) throw new Error('Up to 100 saved workflows per platform are supported.');
      await this.write(workflow, [...items, workflow]);
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
  async update(id: string, input: unknown, expectedFingerprint: string): Promise<void> {
    const workflow = validateWorkflow(input);
    if (workflow.id !== id || builtinWorkflows.some(item => item.id === id)) throw new Error('Saved workflow ids are fixed. Duplicate the workflow to use a new id.');
    const operation = this.pending.then(async () => {
      const items = this.list(); const index = items.findIndex(item => item.id === id);
      if (index < 0) throw new Error('The saved workflow is unavailable. Reopen it or save a duplicate.');
      if (items[index].version !== workflow.version) throw new Error('A saved workflow platform cannot change. Create a new workflow for another platform.');
      if (workflowFingerprint(items[index]) !== expectedFingerprint) throw new Error('This workflow changed since it was opened. Reopen it or save a duplicate to preserve your edits.');
      items[index] = workflow; await this.write(workflow, items);
    });
    this.pending = operation.catch(() => {}); return operation;
  }
  async duplicate(input: unknown): Promise<WorkflowDefinition> {
    const original = validateWorkflow(input);
    const copy = { ...original, id: `workflow-${randomUUID()}`, name: `${original.name.slice(0, 95)} copy` };
    await this.save(copy); return copy;
  }
}
