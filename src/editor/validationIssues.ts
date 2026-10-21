import { validateWorkflow } from '../workflows/validation';
import { validateReleasePipeline } from '../workflows/releasePipeline';
import { WorkflowDraft } from './state';
import type { ValidationIssue } from './protocol';
/** Release pipelines: each step is checked with the steps before it, so ordering errors land on the step that causes them. */
function releaseIssues(draft: WorkflowDraft): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const base = { version: 3, kind: 'release', id: 'draft', name: 'Draft', steps: [{ type: 'build', variant: 'release-aab' }] };
  const probe = (field: string, input: unknown) => { try { validateReleasePipeline(input); } catch (error) { issues.push({ field, message: error instanceof Error ? error.message : String(error) }); } };
  probe('id', { ...base, id: draft.id }); probe('name', { ...base, name: draft.name });
  if (!draft.steps.length) issues.push({ field: 'steps', message: 'Add at least one release step.' });
  draft.steps.forEach((_, index) => {
    const before = issues.length;
    probe(`steps.${index}`, { ...base, steps: draft.steps.slice(0, index + 1) });
    // Report each problem once: skip errors already caused by an earlier step.
    if (issues.length > before && issues.slice(0, before).some(issue => issue.message === issues[issues.length - 1].message)) issues.pop();
  });
  return issues;
}
export function validationIssues(draft: WorkflowDraft): ValidationIssue[] {
  if (draft.version === 3) return releaseIssues(draft);
  const issues: ValidationIssue[] = [];
  const probe = (field: string, input: unknown) => { try { validateWorkflow(input); } catch (error) { issues.push({ field, message: error instanceof Error ? error.message : String(error) }); } };
  const valid = draft.version === 2
    ? { version: 2, platform: 'ios', id: 'draft', name: 'Draft', steps: [{ type: 'deviceIdentity' }] }
    : { version: 1, id: 'draft', name: 'Draft', steps: [{ type: 'metadata' }] };
  probe('id', { ...valid, id: draft.id }); probe('name', { ...valid, name: draft.name });
  if (!draft.steps.length) issues.push({ field: 'steps', message: 'Add at least one step.' });
  draft.steps.forEach((step, index) => {
    const install = draft.steps.slice(0, index).reverse().find(value => value.type === 'install');
    const steps = (step.type === 'launch' || step.type === 'stop') && !step.packageId && install ? [install, step] : [step];
    probe(`steps.${index}`, { ...valid, steps });
  });
  return issues;
}
