import { Device } from '../core/Device';
import type { ReleaseStep } from './releaseTypes';

export type AndroidWorkflowStep =
  | { type: 'install'; apkPath: string }
  | { type: 'launch'; packageId: string; activity?: string }
  | { type: 'stop'; packageId: string }
  | { type: 'screenshot' | 'metadata' }
  | { type: 'logs'; lines: number };
export interface AndroidWorkflowDefinition {
  version: 1;
  id: string;
  name: string;
  steps: AndroidWorkflowStep[];
}
/** Planning-only iOS schema. Identity means discovery fields, never trust or OS metadata. */
export interface IosWorkflowDefinition {
  version: 2;
  platform: 'ios';
  id: string;
  name: string;
  steps: { type: 'deviceIdentity' }[];
}
export type WorkflowDefinition = AndroidWorkflowDefinition | IosWorkflowDefinition;
export type WorkflowStep = AndroidWorkflowStep | IosWorkflowDefinition['steps'][number];
export type ExecutionState = 'running' | 'succeeded' | 'failed' | 'cancelled';
export interface StepOutput { message: string; artifact?: string; data?: Record<string, string> }
export interface StepResult {
  index: number;
  type: WorkflowStep['type'] | ReleaseStep['type'];
  state: ExecutionState;
  output?: StepOutput;
  error?: string;
}
export interface WorkflowResult {
  runId: string;
  workflowId: string;
  serial: string;
  state: ExecutionState;
  steps: StepResult[];
  error?: string;
}
export interface WorkflowActions {
  preflight(definition: WorkflowDefinition, device: Device, signal: AbortSignal): Promise<void>;
  execute(step: WorkflowStep, device: Device, runId: string, index: number, signal: AbortSignal): Promise<StepOutput>;
}
