// Release pipeline types only, with no Node imports, so the editor webview can share them.
export type ReleaseBump = 'build' | 'patch' | 'minor' | 'major';
export type ReleaseStep =
  | { type: 'bumpVersion'; bump: ReleaseBump }
  | { type: 'build'; variant: 'release-apk' | 'release-aab' }
  | { type: 'verifySignature' };
export interface ReleasePipeline { version: 3; kind: 'release'; id: string; name: string; steps: ReleaseStep[] }
