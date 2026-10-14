import type { WorkflowDefinition } from './types';

export const iosExecutionUnavailable = 'iOS workflows can be saved and edited, but execution is disabled until physical-device authorization and capabilities are verified. No device operation was started.';
/** Shared host policy: a valid saved plan is not permission to execute it. */
export function executionUnavailable(definition: Pick<WorkflowDefinition, 'version'>): string | undefined {
  return definition.version === 2 ? iosExecutionUnavailable : undefined;
}
export function requireExecutableWorkflow(definition: WorkflowDefinition): void {
  const reason = executionUnavailable(definition);
  if (reason) throw new Error(reason);
}
