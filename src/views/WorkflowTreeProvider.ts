import * as vscode from 'vscode';
import { builtinWorkflows } from '../workflows/builtins';
import { WorkflowStore } from '../workflows/WorkflowStore';
import { WorkflowDefinition } from '../workflows/types';
import { builtinReleasePipelines, describeReleaseStep, ReleasePipeline, ReleasePipelineStore } from '../workflows/releasePipeline';

export interface WorkflowItem { id: string; name: string; steps: readonly string[]; definition?: WorkflowDefinition; pipeline?: ReleasePipeline; savedPipeline?: boolean }
export class WorkflowTreeProvider implements vscode.TreeDataProvider<WorkflowItem | { label: string }> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly store: WorkflowStore, private readonly pipelines?: ReleasePipelineStore) {}
  /** Release pipelines run on a project folder, not a device. */
  pipelineItems(): WorkflowItem[] {
    const item = (pipeline: ReleasePipeline, savedPipeline: boolean): WorkflowItem => ({ id: pipeline.id, name: pipeline.name, steps: pipeline.steps.map(describeReleaseStep), pipeline, savedPipeline });
    return [...builtinReleasePipelines.map(pipeline => item(pipeline, false)), ...(this.pipelines?.list() ?? []).map(pipeline => item(pipeline, true))];
  }
  refresh(): void { this.changed.fire(); }
  getChildren(element?: WorkflowItem | { label: string }): Array<WorkflowItem | { label: string }> {
    if (element) return 'steps' in element ? element.steps.map((label, index) => ({ label: `${index + 1}. ${label}` })) : [];
    const builtins: WorkflowItem[] = builtinWorkflows.map(item => ({ ...item }));
    let saved: Array<WorkflowItem | { label: string }>, pipelines: Array<WorkflowItem | { label: string }>;
    try { saved = this.store.list().map(definition => ({ id: definition.id, name: definition.name, steps: definition.steps.map(step => step.type), definition })); }
    catch (error) { saved = [{ label: error instanceof Error ? error.message : String(error) }]; }
    try { pipelines = this.pipelineItems(); }
    catch (error) { pipelines = [{ label: error instanceof Error ? error.message : String(error) }]; }
    return [...builtins, ...saved, ...pipelines];
  }
  getTreeItem(element: WorkflowItem | { label: string }): vscode.TreeItem {
    if (!('steps' in element)) return new vscode.TreeItem(element.label);
    const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = element.id;
    if (element.pipeline) {
      item.contextValue = 'mobileflow.releasePipeline';
      item.description = element.savedPipeline ? 'Saved release pipeline' : 'Release pipeline';
      item.tooltip = `${element.name}\n${element.steps.join(' → ')}\nRuns on a project folder (not a device) after one confirmation listing every step.`;
      item.iconPath = new vscode.ThemeIcon('rocket');
      return item;
    }
    item.contextValue = element.definition?.version === 2 ? 'mobileflow.savedIosWorkflow' : element.definition ? 'mobileflow.savedWorkflow' : 'mobileflow.workflow';
    item.description = element.definition?.version === 2 ? 'iOS · Planning only' : element.definition ? 'Saved' : 'Built-in';
    item.tooltip = `${element.name}\n${element.steps.join(' → ')}\n${element.definition?.version === 2 ? 'iOS execution is unavailable. Open in the builder to edit or export.' : 'Preview steps, then use Run Workflow.'}`;
    item.iconPath = new vscode.ThemeIcon('list-ordered');
    return item;
  }
  dispose(): void { this.changed.dispose(); }
}
