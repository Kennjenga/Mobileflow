import { AndroidWorkflowDefinition } from './types';
export const builtinWorkflows = [
  { id: 'install-launch', name: 'Install & Launch', steps: ['install', 'launch'] },
  { id: 'restart-inspect', name: 'Restart & Inspect', steps: ['stop', 'launch', 'metadata', 'screenshot', 'logs'] },
  { id: 'debug-snapshot', name: 'Debug Snapshot', steps: ['metadata', 'screenshot', 'logs'] }
] as const;
export function createBuiltin(id: string, packageId = '', apkPath = '', activity?: string): AndroidWorkflowDefinition {
  const builtin = builtinWorkflows.find(item => item.id === id);
  if (!builtin) throw new Error('Unknown built-in workflow.');
  return { version: 1, id, name: builtin.name, steps: builtin.steps.map(type => {
    if (type === 'install') return { type, apkPath };
    if (type === 'launch') return activity ? { type, packageId, activity } : { type, packageId };
    if (type === 'stop') return { type, packageId };
    if (type === 'logs') return { type, lines: 200 };
    return { type };
  }) };
}
