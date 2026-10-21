import { PlayApiOptions, withPlayEdit } from './playPublisher';

/** A release on any track that is being rolled out in stages. */
export interface StagedRelease { track: string; versionCodes: string[]; status: 'inProgress' | 'halted'; userFraction?: number; name?: string }
export type RolloutAction = { kind: 'increase'; fraction: number } | { kind: 'halt' } | { kind: 'resume' } | { kind: 'complete' };
interface TrackRelease { versionCodes?: string[]; status?: string; userFraction?: number; name?: string; releaseNotes?: unknown[] }
interface Track { track?: string; releases?: TrackRelease[] }

const sameCodes = (a: string[] = [], b: string[] = []) => a.length === b.length && a.every((code, index) => code === b[index]);
export const percent = (fraction: number | undefined) => fraction === undefined ? '?' : `${Math.round(fraction * 1000) / 10}%`;

export function findStagedReleases(tracks: Track[]): StagedRelease[] {
  return tracks.flatMap(track => (track.releases ?? [])
    .filter(release => release.status === 'inProgress' || release.status === 'halted')
    .map(release => ({ track: track.track ?? 'unknown', versionCodes: (release.versionCodes ?? []).map(String), status: release.status as StagedRelease['status'],
      ...(typeof release.userFraction === 'number' ? { userFraction: release.userFraction } : {}), ...(release.name ? { name: release.name } : {}) })));
}

/**
 * Applies an action to the release exactly as Google returned it (keeping its notes and name), so only
 * the status and rollout fraction change. Throws when the action does not fit the release's current state.
 */
export function applyRolloutAction(release: TrackRelease, action: RolloutAction): TrackRelease {
  const status = release.status, current = release.userFraction;
  switch (action.kind) {
    case 'increase':
      if (status !== 'inProgress' && status !== 'halted') throw new Error('Only a staged rollout can be increased.');
      if (!(action.fraction > 0 && action.fraction < 1)) throw new Error('Choose a rollout percentage below 100%. Use "Complete rollout" for 100%.');
      if (current !== undefined && action.fraction <= current) throw new Error(`The rollout is already at ${percent(current)}. Google Play only allows increasing it.`);
      return { ...release, status: 'inProgress', userFraction: action.fraction };
    case 'halt':
      if (status !== 'inProgress') throw new Error('Only a rollout that is in progress can be halted.');
      return { ...release, status: 'halted' };
    case 'resume':
      if (status !== 'halted') throw new Error('Only a halted rollout can be resumed.');
      return { ...release, status: 'inProgress' };
    case 'complete': {
      if (status !== 'inProgress' && status !== 'halted') throw new Error('Only a staged rollout can be completed.');
      const { userFraction: _dropped, ...rest } = release;
      return { ...rest, status: 'completed' };
    }
  }
}

/** Lists staged rollouts on every track. Read-only: the edit is discarded, never committed. */
export async function readStagedReleases(packageName: string, token: string, options: PlayApiOptions = {}): Promise<StagedRelease[]> {
  return withPlayEdit(packageName, token, { ...options, commit: false }, async edit => findStagedReleases((await edit.get<{ tracks?: Track[] }>('tracks')).tracks ?? []));
}

/**
 * Changes one staged release. The track is read again inside the edit, so a release that changed in
 * Play Console since it was listed is refused instead of overwritten.
 */
export async function updateRollout(packageName: string, target: StagedRelease, action: RolloutAction, token: string, options: PlayApiOptions = {}): Promise<TrackRelease> {
  return withPlayEdit(packageName, token, { ...options, commit: true }, async edit => {
    const track = await edit.get<Track>(`tracks/${encodeURIComponent(target.track)}`);
    const release = (track.releases ?? []).find(candidate => sameCodes(candidate.versionCodes?.map(String), target.versionCodes));
    if (!release) throw new Error(`versionCode ${target.versionCodes.join(', ')} is no longer on the ${target.track} track. Refresh and try again.`);
    if (release.status !== target.status || release.userFraction !== target.userFraction) {
      throw new Error(`The ${target.track} release changed in Play Console since it was listed (now ${release.status}${release.userFraction !== undefined ? ` at ${percent(release.userFraction)}` : ''}). Refresh and try again.`);
    }
    const updated = applyRolloutAction(release, action);
    // As in Google's staged-rollout guide, the update names only the release being changed.
    await edit.put(`tracks/${encodeURIComponent(target.track)}`, { track: target.track, releases: [updated] });
    return updated;
  });
}
