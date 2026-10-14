import * as vscode from 'vscode';
import { builtinWorkflows } from '../workflows/builtins';
import { WorkflowStore } from '../workflows/WorkflowStore';
import { WorkflowDefinition } from '../workflows/types';

export interface WorkflowItem { id: string; name: string; steps: readonly string[]; definition?: WorkflowDefinition }
export class WorkflowTreeProvider implements vscode.TreeDataProvider<WorkflowItem | { label: string }> {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  constructor(private readonly store: WorkflowStore) {}
  refresh(): void { this.changed.fire(); }
  getChildren(element?: WorkflowItem | { label: string }): Array<WorkflowItem | { label: string }> {
    if (element) return 'steps' in element ? element.steps.map((label, index) => ({ label: `${index + 1}. ${label}` })) : [];
    const builtins: WorkflowItem[] = builtinWorkflows.map(item => ({ ...item }));
    try { return [...builtins, ...this.store.list().map(definition => ({ id: definition.id, name: definition.name, steps: definition.steps.map(step => step.type), definition }))]; }
    catch (error) { return [...builtins, { label: error instanceof Error ? error.message : String(error) }]; }
  }
  getTreeItem(element: WorkflowItem | { label: string }): vscode.TreeItem {
    if (!('steps' in element)) return new vscode.TreeItem(element.label);
    const item = new vscode.TreeItem(element.name, vscode.TreeItemCollapsibleState.Collapsed);
    item.id = element.id;
    item.contextValue = element.definition?.version === 2 ? 'mobileflow.savedIosWorkflow' : element.definition ? 'mobileflow.savedWorkflow' : 'mobileflow.workflow';
    item.description = element.definition?.version === 2 ? 'iOS · Planning only' : element.definition ? 'Saved' : 'Built-in';
    item.tooltip = `${element.name}\n${element.steps.join(' → ')}\n${element.definition?.version === 2 ? 'iOS execution is unavailable. Open in the builder to edit or export.' : 'Preview steps, then use Run Workflow.'}`;
    item.iconPath = new vscode.ThemeIcon('list-ordered');
    return item;
  }
  dispose(): void { this.changed.dispose(); }
}
