import * as vscode from 'vscode';
import { BuildPlan } from './projectBuild';
import { CommandCancelled } from '../utils/processRunner';

/** What a build task needs; Android BuildPlans and iOS plans both fit. */
export type TaskPlan = Pick<BuildPlan, 'directory' | 'command' | 'args' | 'env' | 'shell' | 'label'> & { kind: string };
/** VS Code owns the build terminal and process tree. Only this run's task is terminated. */
export class BuildTaskRunner implements vscode.Disposable {
  private execution?: vscode.TaskExecution;
  private cancelled = false;
  private active = false;
  private disposed = false;
  cancel(): void { this.cancelled = true; this.execution?.terminate(); }
  dispose(): void { this.disposed = true; this.cancel(); }
  async run(plan: TaskPlan): Promise<void> {
    if (this.active) throw new Error('A project build is already running.');
    if (this.disposed) throw new Error('MobileFlow has stopped.');
    this.active = true; this.cancelled = false;
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const execution = plan.shell
      ? new vscode.ShellExecution({ value: plan.command, quoting: vscode.ShellQuoting.Strong }, plan.args.map(value => ({ value, quoting: vscode.ShellQuoting.Strong })), { cwd: plan.directory, env: plan.env })
      : new vscode.ProcessExecution(plan.command, plan.args, { cwd: plan.directory, env: plan.env });
    const task = new vscode.Task({ type: 'mobileflow-build', runId }, vscode.TaskScope.Global, plan.label ?? `${plan.kind}: Android debug APK`, 'MobileFlow', execution, []);
    task.group = vscode.TaskGroup.Build;
    task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true, focus: false, showReuseMessage: true };
    let finished = false;
    let processEnd: vscode.Disposable | undefined, taskEnd: vscode.Disposable | undefined;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    try {
      await new Promise<void>((resolve, reject) => {
        const matches = (value: vscode.TaskExecution) => value.task.definition.runId === runId;
        processEnd = vscode.tasks.onDidEndTaskProcess(event => {
          if (!matches(event.execution)) return;
          if (this.cancelled) reject(new CommandCancelled());
          else if (event.exitCode === 0) resolve();
          else reject(new Error(`Build ${event.exitCode === undefined ? 'ended without a confirmed exit code' : `failed (exit code ${event.exitCode})`}. See the MobileFlow build terminal for compiler and dependency errors.`));
        });
        taskEnd = vscode.tasks.onDidEndTask(event => {
          if (matches(event.execution)) fallback = setTimeout(() => reject(this.cancelled ? new CommandCancelled() : new Error('Build ended without a confirmed process result. Inspect the build terminal.')), 100);
        });
        void vscode.tasks.executeTask(task).then(value => {
          if (finished) return;
          this.execution = value;
          if (this.cancelled || this.disposed) value.terminate();
        }, reject);
      });
    } finally {
      finished = true; clearTimeout(fallback); processEnd?.dispose(); taskEnd?.dispose(); this.execution = undefined; this.active = false;
    }
  }
}
