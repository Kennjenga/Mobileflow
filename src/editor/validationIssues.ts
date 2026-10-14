import { validateWorkflow } from '../workflows/validation';
import { WorkflowDraft } from './state';
import type { ValidationIssue } from './protocol';
export function validationIssues(draft: WorkflowDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const probe = (field: string, input: unknown) => { try { validateWorkflow(input); } catch (error) { issues.push({ field, message: error instanceof Error ? error.message : String(error) }); } };
  const valid = draft.version === 2
    ? { version: 2, platform: 'ios', id: 'draft', name: 'Draft', steps: [{ type: 'deviceIdentity' }] }
    : { version: 1, id: 'draft', name: 'Draft', steps: [{ type: 'metadata' }] };
  probe('id', { ...valid, id: draft.id }); probe('name', { ...valid, name: draft.name });
  if (!draft.steps.length) issues.push({ field: 'steps', message: 'Add at least one step.' });
  draft.steps.forEach((step, index) => probe(`steps.${index}`, { ...valid, steps: [step] }));
  return issues;
}
