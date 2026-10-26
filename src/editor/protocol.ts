import { only, parseDraft, record, WorkflowDraft } from './state';
import type { StepResult, WorkflowResult } from '../workflows/types';
export interface ValidationIssue { field: string; message: string }

export type EditorRequest = { version: 1; requestId: string } & (
  | { type: 'ready' | 'save' | 'duplicate' | 'run' | 'cancel' | 'import' | 'export' }
  | { type: 'edit'; draft: WorkflowDraft }
  | { type: 'new'; templateId?: string; platform?: 'android' | 'ios' | 'release' }
  | { type: 'open'; id: string }
  | { type: 'pickApk'; index: number }
);
export interface EditorState {
  draft: WorkflowDraft; openedId?: string; baseFingerprint?: string; dirty: boolean; busy: boolean;
  saved: { id: string; name: string }[]; issues: ValidationIssue[];
  executionUnavailable?: string;
  execution?: { state: 'preparing' | 'running' | 'finished'; serial?: string; steps: StepResult[]; result?: WorkflowResult };
}
export type EditorEvent =
  | { type: 'state'; requestId: string; state: EditorState }
  | { type: 'error'; requestId: string; message: string }
  | { type: 'execution'; state: 'preparing' | 'running' | 'finished'; serial?: string; step?: StepResult; result?: WorkflowResult };

export function parseEditorRequest(input: unknown): EditorRequest {
  let encoded: string; try { encoded = JSON.stringify(input); } catch { throw new Error('Editor request is not serializable.'); }
  if (!encoded || new TextEncoder().encode(encoded).byteLength > 64 * 1024) throw new Error('Editor requests must be at most 64 KiB.');
  const value = record(input);
  if (value.version !== 1 || typeof value.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,64}$/.test(value.requestId)) throw new Error('Invalid editor protocol version or request identity.');
  const base = { version: 1 as const, requestId: value.requestId };
  switch (value.type) {
    case 'ready': case 'save': case 'duplicate': case 'run': case 'cancel': case 'import': case 'export':
      only(value, ['version', 'requestId', 'type']); return { ...base, type: value.type };
    case 'edit': only(value, ['version', 'requestId', 'type', 'draft']); return { ...base, type: 'edit', draft: parseDraft(value.draft) };
    case 'new':
      only(value, ['version', 'requestId', 'type', 'templateId', 'platform']);
      if (value.platform !== undefined && value.platform !== 'android' && value.platform !== 'ios' && value.platform !== 'release') throw new Error('Choose Android, iOS or a release pipeline.');
      if (value.templateId !== undefined && (typeof value.templateId !== 'string' || value.templateId.length > 64)) throw new Error('Invalid template identity.');
      return { ...base, type: 'new', templateId: value.templateId as string | undefined, platform: value.platform as 'android' | 'ios' | 'release' | undefined };
    case 'open':
      only(value, ['version', 'requestId', 'type', 'id']); if (typeof value.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value.id)) throw new Error('Invalid saved workflow identity.'); return { ...base, type: 'open', id: value.id };
    case 'pickApk':
      only(value, ['version', 'requestId', 'type', 'index']); if (!Number.isInteger(value.index) || (value.index as number) < 0 || (value.index as number) >= 20) throw new Error('Choose an existing install step.'); return { ...base, type: 'pickApk', index: value.index as number };
    default: throw new Error('Unknown editor action.');
  }
}
