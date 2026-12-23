import {
  normalizeBeat,
  normalizeCameraAngle,
  normalizeCameraMove,
  normalizeDurationSec,
  normalizeShotSize,
  normalizeStringArray,
  normalizeTransition,
} from './shotCompatibility';
import type {
  DramaProject,
  EpisodeItem,
  EpisodePlanItem,
  LocationAsset,
  SceneItem,
  SeasonItem,
  SeriesMetadata,
  ShotItem,
} from './types';

function makeUid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function stripEpisodeTitleSuffix(title: string): string {
  const cleaned = (title || '')
    .replace(/\s*[·\-—]\s*(?:S\d+E\d+|第\s*\d+\s*季).*$/iu, '')
    .trim();
  return cleaned || (title || '').trim() || '未命名剧集';
}

export function deriveScenesFromShots(
  shots: ShotItem[],
  locations: LocationAsset[],
): { scenes: SceneItem[]; shots: ShotItem[] } {
  if (!shots || shots.length === 0) {
    return { scenes: [], shots: [] };
  }
  const locById = new Map(locations.map((l) => [l.id, l]));
  const runs: Array<{ locId?: string; shotIndices: number[] }> = [];

  shots.forEach((shot, idx) => {
    const locId = shot.locationId && locById.has(shot.locationId) ? shot.locationId : undefined;
    const prevRun = runs[runs.length - 1];
    if (prevRun && (prevRun.locId ?? '__none__') === (locId ?? '__none__')) {
      prevRun.shotIndices.push(idx);
    } else {
      runs.push({ locId, shotIndices: [idx] });
    }
  });

  const scenes: SceneItem[] = [];
  const nextShots = shots.map((s) => ({ ...s }));

  runs.forEach((run, rIdx) => {
    const loc = run.locId ? locById.get(run.locId) : undefined;
    const rawKey = (run.locId || 'none').replace(/[^a-zA-Z0-9_-]/g, '');
    const sceneId = `scene_${rIdx + 1}_${rawKey || 'loc'}`;
    const firstShot = shots[run.shotIndices[0]];
    scenes.push({
      id: sceneId,
      index: rIdx + 1,
      title: loc?.name || firstShot?.title || `第${rIdx + 1}场`,
      locationId: loc?.id,
      timeOfDay: loc?.timeOfDay,
    });
    for (const sIdx of run.shotIndices) {
      nextShots[sIdx].sceneId = sceneId;
    }
  });

  return { scenes, shots: nextShots };
}

export function collectEpisodeLocationIds(
  scenes: SceneItem[],
  shots: ShotItem[],
  validLocIds: Set<string>,
  existing?: string[],
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  const push = (id?: string) => {
    if (!id || !validLocIds.has(id) || seen.has(id)) return;
    seen.add(id);
    ordered.push(id);
  };
  for (const id of existing ?? []) push(id);
  for (const sc of scenes) push(sc.locationId);
  for (const sh of shots) push(sh.locationId);
  return ordered;
}

export function syncDerivedSeries(
  project: DramaProject,
  _seasons: SeasonItem[],
  activeSeason: SeasonItem,
  activeEpisode: EpisodeItem,
): SeriesMetadata {
  const baseTitle =
    stripEpisodeTitleSuffix(project.series?.seriesTitle || project.title) || project.title;
  return {
    seriesId: project.series?.seriesId || `series_${project.id.replace(/^drama_/, '')}`,
    seriesTitle: baseTitle,
    seasonNumber: activeSeason.seasonNumber,
    episodeNumber: activeEpisode.episodeNumber,
    totalEpisodes: activeSeason.episodes.length,
    episodePlans: activeSeason.episodes.map((ep) => ({
      episodeNumber: ep.episodeNumber,
      title: ep.title,
      hookSummary: ep.hookSummary,
      cliffhanger: ep.cliffhanger,
      status: ep.status,
      projectId: project.id,
    })),
  };
}

export function projectActiveEpisode(
  project: DramaProject,
  seasons: SeasonItem[],
  activeSeasonId: string,
  activeEpisodeId: string,
): DramaProject {
  const activeSeason = seasons.find((s) => s.id === activeSeasonId) ?? seasons[0];
  const activeEpisode =
    activeSeason.episodes.find((e) => e.id === activeEpisodeId) ?? activeSeason.episodes[0];
  const normalizedTitle = stripEpisodeTitleSuffix(project.title);

  return {
    ...project,
    title: normalizedTitle,
    seasons,
    activeSeasonId: activeSeason.id,
    activeEpisodeId: activeEpisode.id,
    scenes: activeEpisode.scenes,
    shots: activeEpisode.shots,
    editConfig: {
      ...project.editConfig,
      ...(activeEpisode.musicPlan
        ? { musicPlan: activeEpisode.musicPlan }
        : {}),
    },
    scriptSummary: activeEpisode.scriptSummary,
    lastExportPath: activeEpisode.lastExportPath,
    lastSrtPath: activeEpisode.lastSrtPath,
    lastFcpxmlPath: activeEpisode.lastFcpxmlPath,
    series: syncDerivedSeries(
      { ...project, title: normalizedTitle },
      seasons,
      activeSeason,
      activeEpisode,
    ),
  };
}

function makeBlankEpisode(
  seasonNumber: number,
  episodeNumber: number,
  opts?: Partial<Pick<EpisodeItem, 'title' | 'hookSummary' | 'cliffhanger' | 'scriptSummary' | 'locationIds'>>,
): EpisodeItem {
  return {
    id: `ep_s${seasonNumber}_e${episodeNumber}_${Math.random().toString(36).slice(2, 6)}`,
    episodeNumber,
    title: opts?.title?.trim() || `第${episodeNumber}集`,
    hookSummary: opts?.hookSummary?.trim() || '',
    cliffhanger: opts?.cliffhanger?.trim() || '',
    scriptSummary: opts?.scriptSummary?.trim() || '',
    status: 'planned',
    locationIds: opts?.locationIds ?? [],
    scenes: [],
    shots: [],
  };
}

function cleanEpisodeRecord(
  ep: EpisodeItem,
  validLocIds: Set<string>,
  locations: LocationAsset[],
): EpisodeItem {
  let scenes = Array.isArray(ep.scenes) ? ep.scenes.map((sc) => ({ ...sc })) : [];
  let shots = Array.isArray(ep.shots) ? ep.shots.map((sh) => ({ ...sh })) : [];

  if (shots.length > 0 && scenes.length === 0) {
    const derived = deriveScenesFromShots(shots, locations);
    scenes = derived.scenes;
    shots = derived.shots;
  }

  scenes = scenes.map((sc, i) => ({
    ...sc,
    index: i + 1,
    locationId: sc.locationId && validLocIds.has(sc.locationId) ? sc.locationId : undefined,
  }));
  const validSceneIds = new Set(scenes.map((sc) => sc.id));
  shots = shots.map((sh, i) => ({
    ...sh,
    index: i + 1,
    sceneId: sh.sceneId && validSceneIds.has(sh.sceneId) ? sh.sceneId : undefined,
    locationId: sh.locationId && validLocIds.has(sh.locationId) ? sh.locationId : undefined,
    beat: normalizeBeat(sh.beat),
    shotSize: normalizeShotSize(sh.shotSize),
    cameraMove: normalizeCameraMove(sh.cameraMove),
    cameraAngle: normalizeCameraAngle(sh.cameraAngle),
    transitionIn: normalizeTransition(sh.transitionIn),
    durationSec: normalizeDurationSec(sh.durationSec),
    characterIds: normalizeStringArray(sh.characterIds),
  }));

  const locationIds = Array.from(
    new Set((ep.locationIds ?? []).filter((id) => validLocIds.has(id))),
  );
  const status: EpisodeItem['status'] = ep.lastExportPath
    ? 'produced'
    : shots.length > 0 && ep.status === 'planned'
      ? 'drafted'
      : ep.status || (shots.length > 0 ? 'drafted' : 'planned');

  return {
    ...ep,
    id: ep.id || makeUid('ep'),
    title: ep.title?.trim() || `第${ep.episodeNumber}集`,
    hookSummary: ep.hookSummary ?? '',
    cliffhanger: ep.cliffhanger ?? '',
    scriptSummary: ep.scriptSummary ?? '',
    status,
    locationIds,
    scenes,
    shots,
  };
}

export function normalizeProjectOnLoad(raw: DramaProject): DramaProject {
  const locations = Array.isArray(raw.locations) ? raw.locations : [];
  const validLocIds = new Set(locations.map((l) => l.id));

  if (Array.isArray(raw.seasons) && raw.seasons.length > 0) {
    const cleanedSeasons: SeasonItem[] = [...raw.seasons]
      .sort((a, b) => a.seasonNumber - b.seasonNumber)
      .map((s) => {
        const sNum = Math.max(1, Math.round(s.seasonNumber || 1));
        const eps = (Array.isArray(s.episodes) ? s.episodes : [])
          .map((ep) => cleanEpisodeRecord(ep, validLocIds, locations))
          .sort((a, b) => a.episodeNumber - b.episodeNumber);
        return {
          ...s,
          id: s.id || `season_${sNum}`,
          seasonNumber: sNum,
          title: s.title?.trim() || `第 ${sNum} 季`,
          episodes: eps.length > 0 ? eps : [makeBlankEpisode(sNum, 1)],
        };
      });

    return projectActiveEpisode(
      raw,
      cleanedSeasons,
      raw.activeSeasonId || cleanedSeasons[0].id,
      raw.activeEpisodeId || cleanedSeasons[0].episodes[0].id,
    );
  }

  // Migrate legacy single-episode project.json in memory without losing any assets or takes
  const seasonNum = Math.max(1, raw.series?.seasonNumber ?? 1);
  const curEpNum = Math.max(1, raw.series?.episodeNumber ?? 1);
  const derived = deriveScenesFromShots(raw.shots ?? [], locations);
  let activeLocIds = collectEpisodeLocationIds(derived.scenes, derived.shots, validLocIds);
  if (activeLocIds.length === 0 && locations.length > 0) {
    activeLocIds = locations.map((l) => l.id);
  }

  const plans = raw.series?.episodePlans ?? [];
  const episodes: EpisodeItem[] = [];

  if (plans.length > 0) {
    for (const plan of plans) {
      const isCurrent = plan.episodeNumber === curEpNum;
      if (isCurrent) {
        episodes.push({
          id: `ep_s${seasonNum}_e${plan.episodeNumber}`,
          episodeNumber: plan.episodeNumber,
          title: plan.title?.trim() || `第${plan.episodeNumber}集`,
          hookSummary: plan.hookSummary || raw.logline || '',
          cliffhanger: plan.cliffhanger || '',
          scriptSummary: raw.scriptSummary || '',
          status: raw.lastExportPath
            ? 'produced'
            : derived.shots.length > 0
              ? plan.status === 'produced'
                ? 'produced'
                : 'drafted'
              : plan.status || 'planned',
          locationIds: activeLocIds,
          scenes: derived.scenes,
          shots: derived.shots,
          lastExportPath: raw.lastExportPath,
          lastSrtPath: raw.lastSrtPath,
          lastFcpxmlPath: raw.lastFcpxmlPath,
        });
      } else {
        episodes.push({
          id: `ep_s${seasonNum}_e${plan.episodeNumber}`,
          episodeNumber: plan.episodeNumber,
          title: plan.title?.trim() || `第${plan.episodeNumber}集`,
          hookSummary: plan.hookSummary || '',
          cliffhanger: plan.cliffhanger || '',
          scriptSummary: plan.hookSummary || '',
          // Unmerged legacy sibling projects don't store shots inside this JSON
          status: 'planned',
          locationIds: [],
          scenes: [],
          shots: [],
        });
      }
    }
    if (!episodes.some((e) => e.episodeNumber === curEpNum)) {
      episodes.push({
        id: `ep_s${seasonNum}_e${curEpNum}`,
        episodeNumber: curEpNum,
        title: `第${curEpNum}集`,
        hookSummary: raw.logline || '',
        cliffhanger: '',
        scriptSummary: raw.scriptSummary || '',
        status: raw.lastExportPath ? 'produced' : derived.shots.length > 0 ? 'drafted' : 'planned',
        locationIds: activeLocIds,
        scenes: derived.scenes,
        shots: derived.shots,
        lastExportPath: raw.lastExportPath,
        lastSrtPath: raw.lastSrtPath,
        lastFcpxmlPath: raw.lastFcpxmlPath,
      });
    }
    episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  } else {
    episodes.push({
      id: `ep_s${seasonNum}_e1`,
      episodeNumber: 1,
      title: '第1集',
      hookSummary: raw.logline || '',
      cliffhanger: '',
      scriptSummary: raw.scriptSummary || '',
      status: raw.lastExportPath ? 'produced' : derived.shots.length > 0 ? 'drafted' : 'planned',
      locationIds: activeLocIds,
      scenes: derived.scenes,
      shots: derived.shots,
      lastExportPath: raw.lastExportPath,
      lastSrtPath: raw.lastSrtPath,
      lastFcpxmlPath: raw.lastFcpxmlPath,
    });
  }

  const season: SeasonItem = {
    id: `season_${seasonNum}`,
    seasonNumber: seasonNum,
    title: `第 ${seasonNum} 季`,
    episodes,
  };
  const activeEp = episodes.find((e) => e.episodeNumber === curEpNum) ?? episodes[0];

  return projectActiveEpisode(raw, [season], season.id, activeEp.id);
}

export function commitActiveEpisodeToSeasons(project: DramaProject): DramaProject {
  if (!project.seasons || project.seasons.length === 0) {
    return normalizeProjectOnLoad(project);
  }

  const locations = project.locations ?? [];
  const validLocIds = new Set(locations.map((l) => l.id));
  const activeSeason =
    project.seasons.find((s) => s.id === project.activeSeasonId) ?? project.seasons[0];
  const activeEpisode =
    activeSeason.episodes.find((e) => e.id === project.activeEpisodeId) ?? activeSeason.episodes[0];

  const rawScenes = project.scenes ?? activeEpisode.scenes ?? [];
  const topScenes: SceneItem[] = rawScenes.map((sc, i) => ({
    ...sc,
    index: i + 1,
    locationId: sc.locationId && validLocIds.has(sc.locationId) ? sc.locationId : undefined,
  }));
  const validSceneIds = new Set(topScenes.map((sc) => sc.id));

  const topShots: ShotItem[] = (project.shots ?? []).map((sh, i) => ({
    ...sh,
    index: i + 1,
    sceneId: sh.sceneId && validSceneIds.has(sh.sceneId) ? sh.sceneId : undefined,
    locationId: sh.locationId && validLocIds.has(sh.locationId) ? sh.locationId : undefined,
  }));

  const nextStatus: EpisodeItem['status'] = project.lastExportPath
    ? 'produced'
    : topShots.length > 0 && activeEpisode.status === 'planned'
      ? 'drafted'
      : activeEpisode.status;

  const updatedLocationIds = Array.from(
    new Set((activeEpisode.locationIds ?? []).filter((id) => validLocIds.has(id))),
  );

  const nextSeasons = project.seasons.map((s) => {
    if (s.id !== activeSeason.id) return s;
    return {
      ...s,
      episodes: s.episodes.map((ep) => {
        if (ep.id !== activeEpisode.id) return ep;
        return {
          ...ep,
          scenes: topScenes,
          shots: topShots,
          scriptSummary: project.scriptSummary ?? '',
          musicPlan: project.editConfig?.musicPlan ?? ep.musicPlan,
          lastExportPath: project.lastExportPath,
          lastSrtPath: project.lastSrtPath,
          lastFcpxmlPath: project.lastFcpxmlPath,
          locationIds: updatedLocationIds,
          status: nextStatus,
        };
      }),
    };
  });

  return projectActiveEpisode(project, nextSeasons, activeSeason.id, activeEpisode.id);
}

export function getActiveHierarchy(project: DramaProject): {
  seasons: SeasonItem[];
  season: SeasonItem;
  episode: EpisodeItem;
} {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = committed.seasons!;
  const season = seasons.find((s) => s.id === committed.activeSeasonId) ?? seasons[0];
  const episode = season.episodes.find((e) => e.id === committed.activeEpisodeId) ?? season.episodes[0];
  return { seasons, season, episode };
}

export function switchActiveEpisode(
  project: DramaProject,
  seasonId: string,
  episodeId: string,
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = committed.seasons!;
  const targetSeason = seasons.find((s) => s.id === seasonId) ?? seasons[0];
  const targetEpisode =
    targetSeason.episodes.find((e) => e.id === episodeId) ?? targetSeason.episodes[0];
  return projectActiveEpisode(committed, seasons, targetSeason.id, targetEpisode.id);
}

export function upsertSeasonAndEpisode(
  project: DramaProject,
  opts: {
    seasonNumber: number;
    episodeNumber: number;
    episodeTitle?: string;
    episodeIdea?: string;
    switchTo?: boolean;
  },
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasonNum = Math.max(1, Math.round(opts.seasonNumber || 1));
  const epNum = Math.max(1, Math.round(opts.episodeNumber || 1));
  let seasons = [...committed.seasons!];

  let targetSeason = seasons.find((s) => s.seasonNumber === seasonNum);
  if (!targetSeason) {
    targetSeason = {
      id: `season_${seasonNum}_${Math.random().toString(36).slice(2, 5)}`,
      seasonNumber: seasonNum,
      title: `第 ${seasonNum} 季`,
      episodes: [
        makeBlankEpisode(seasonNum, epNum, {
          title: opts.episodeTitle,
          hookSummary: opts.episodeIdea,
        }),
      ],
    };
    seasons = [...seasons, targetSeason].sort((a, b) => a.seasonNumber - b.seasonNumber);
  } else {
    const existingEp = targetSeason.episodes.find((e) => e.episodeNumber === epNum);
    let nextEpisodes: EpisodeItem[];
    if (existingEp) {
      nextEpisodes = targetSeason.episodes.map((e) =>
        e.id !== existingEp.id
          ? e
          : {
              ...e,
              title: opts.episodeTitle?.trim() || e.title,
              hookSummary: opts.episodeIdea?.trim() || e.hookSummary,
            },
      );
    } else {
      nextEpisodes = [
        ...targetSeason.episodes,
        makeBlankEpisode(seasonNum, epNum, {
          title: opts.episodeTitle,
          hookSummary: opts.episodeIdea,
        }),
      ].sort((a, b) => a.episodeNumber - b.episodeNumber);
    }
    seasons = seasons.map((s) =>
      s.id !== targetSeason!.id ? s : { ...s, episodes: nextEpisodes },
    );
    targetSeason = seasons.find((s) => s.id === targetSeason!.id)!;
  }

  const targetEp = targetSeason.episodes.find((e) => e.episodeNumber === epNum)!;
  const nextSeasonId = opts.switchTo === false ? committed.activeSeasonId! : targetSeason.id;
  const nextEpId = opts.switchTo === false ? committed.activeEpisodeId! : targetEp.id;

  return projectActiveEpisode(committed, seasons, nextSeasonId, nextEpId);
}

export function upsertSeasonOutline(
  project: DramaProject,
  opts: {
    seasonNumber: number;
    premise?: string;
    episodePlans: EpisodePlanItem[];
  },
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasonNum = Math.max(1, Math.round(opts.seasonNumber || 1));
  const plans = [...opts.episodePlans].sort((a, b) => a.episodeNumber - b.episodeNumber);
  let seasons = [...committed.seasons!];

  let targetSeason = seasons.find((s) => s.seasonNumber === seasonNum);
  const existingMap = new Map((targetSeason?.episodes ?? []).map((ep) => [ep.episodeNumber, ep]));

  const nextEpisodes: EpisodeItem[] = [];
  for (const plan of plans) {
    const prev = existingMap.get(plan.episodeNumber);
    if (prev) {
      nextEpisodes.push({
        ...prev,
        title: plan.title?.trim() || prev.title,
        hookSummary: plan.hookSummary || prev.hookSummary,
        cliffhanger: plan.cliffhanger || prev.cliffhanger,
      });
    } else {
      nextEpisodes.push({
        ...makeBlankEpisode(seasonNum, plan.episodeNumber, {
          title: plan.title,
          hookSummary: plan.hookSummary,
          cliffhanger: plan.cliffhanger,
        }),
        scriptSummary: plan.hookSummary || '',
      });
    }
  }

  // Keep any existing non-empty episodes whose episodeNumber > plans.length so produced work is never dropped
  const maxPlanEp = plans[plans.length - 1]?.episodeNumber ?? 0;
  for (const ep of targetSeason?.episodes ?? []) {
    if (ep.episodeNumber > maxPlanEp && (ep.shots.length > 0 || ep.status !== 'planned')) {
      nextEpisodes.push(ep);
    }
  }
  nextEpisodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  if (nextEpisodes.length === 0) {
    nextEpisodes.push(makeBlankEpisode(seasonNum, 1));
  }

  if (!targetSeason) {
    targetSeason = {
      id: `season_${seasonNum}_${Math.random().toString(36).slice(2, 5)}`,
      seasonNumber: seasonNum,
      title: `第 ${seasonNum} 季`,
      premise: opts.premise,
      episodes: nextEpisodes,
    };
    seasons = [...seasons, targetSeason].sort((a, b) => a.seasonNumber - b.seasonNumber);
  } else {
    seasons = seasons.map((s) =>
      s.id !== targetSeason!.id
        ? s
        : {
            ...s,
            premise: opts.premise ?? s.premise,
            episodes: nextEpisodes,
          },
    );
    targetSeason = seasons.find((s) => s.id === targetSeason!.id)!;
  }

  const nextSeasonId = targetSeason.id;
  const keepCurrentEp = targetSeason.episodes.find((e) => e.id === committed.activeEpisodeId);
  const nextEpisodeId = keepCurrentEp ? keepCurrentEp.id : targetSeason.episodes[0].id;
  return projectActiveEpisode(committed, seasons, nextSeasonId, nextEpisodeId);
}

export function addSeasonToProject(project: DramaProject): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = [...committed.seasons!];
  const nextNum = seasons.reduce((m, s) => Math.max(m, s.seasonNumber), 0) + 1;
  const newEp = makeBlankEpisode(nextNum, 1, { title: '第1集' });
  const newSeason: SeasonItem = {
    id: `season_${nextNum}_${Math.random().toString(36).slice(2, 5)}`,
    seasonNumber: nextNum,
    title: `第 ${nextNum} 季`,
    episodes: [newEp],
  };
  return projectActiveEpisode(committed, [...seasons, newSeason], newSeason.id, newEp.id);
}

export function addEpisodeToSeason(project: DramaProject, seasonId: string): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = committed.seasons!;
  const targetSeason = seasons.find((s) => s.id === seasonId) ?? seasons[0];
  const nextEpNum = targetSeason.episodes.reduce((m, e) => Math.max(m, e.episodeNumber), 0) + 1;
  const newEp = makeBlankEpisode(targetSeason.seasonNumber, nextEpNum);
  const nextSeasons = seasons.map((s) =>
    s.id !== targetSeason.id ? s : { ...s, episodes: [...s.episodes, newEp] },
  );
  return projectActiveEpisode(committed, nextSeasons, targetSeason.id, newEp.id);
}

export function removeEpisodeFromProject(
  project: DramaProject,
  seasonNumber: number,
  episodeNumber: number,
): { project: DramaProject; deletedEpisodeId?: string } {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = committed.seasons!;
  const targetSeason = seasons.find((s) => s.seasonNumber === seasonNumber);
  if (!targetSeason) return { project: committed };
  const targetEp = targetSeason.episodes.find((e) => e.episodeNumber === episodeNumber);
  if (!targetEp) return { project: committed };

  const remainingInSeason = targetSeason.episodes.filter((e) => e.id !== targetEp.id);
  let nextSeasons: SeasonItem[];

  if (remainingInSeason.length > 0) {
    nextSeasons = seasons.map((s) =>
      s.id !== targetSeason.id ? s : { ...s, episodes: remainingInSeason },
    );
  } else if (seasons.length > 1) {
    nextSeasons = seasons.filter((s) => s.id !== targetSeason.id);
  } else {
    // Preserve the project & global assets by leaving a clean S1E1 placeholder
    nextSeasons = [
      {
        ...targetSeason,
        episodes: [makeBlankEpisode(targetSeason.seasonNumber, 1, { title: '第1集' })],
      },
    ];
  }

  const nextActiveSeason =
    nextSeasons.find((s) => s.id === committed.activeSeasonId) ?? nextSeasons[0];
  const nextActiveEpisode =
    nextActiveSeason.episodes.find((e) => e.id === committed.activeEpisodeId) ??
    nextActiveSeason.episodes[0];

  return {
    project: projectActiveEpisode(committed, nextSeasons, nextActiveSeason.id, nextActiveEpisode.id),
    deletedEpisodeId: targetEp.id,
  };
}

export function removeSeasonFromProject(
  project: DramaProject,
  seasonNumber: number,
  deleteAllEpisodes: boolean,
): { project: DramaProject; deletedCount: number } {
  const committed = commitActiveEpisodeToSeasons(project);
  const seasons = committed.seasons!;
  const targetSeason = seasons.find((s) => s.seasonNumber === seasonNumber);
  if (!targetSeason) return { project: committed, deletedCount: 0 };

  let deletedCount = 0;
  let nextSeasons: SeasonItem[];

  if (!deleteAllEpisodes) {
    const kept = targetSeason.episodes.filter(
      (ep) => ep.id === committed.activeEpisodeId || ep.shots.length > 0 || ep.status !== 'planned',
    );
    deletedCount = targetSeason.episodes.length - kept.length;
    const safeKept =
      kept.length > 0 ? kept : [makeBlankEpisode(targetSeason.seasonNumber, 1, { title: '第1集' })];
    nextSeasons = seasons.map((s) =>
      s.id !== targetSeason.id ? s : { ...s, episodes: safeKept },
    );
  } else {
    deletedCount = targetSeason.episodes.length;
    const otherSeasons = seasons.filter((s) => s.id !== targetSeason.id);
    if (otherSeasons.length > 0) {
      nextSeasons = otherSeasons;
    } else {
      nextSeasons = [
        {
          id: `season_1_${Math.random().toString(36).slice(2, 5)}`,
          seasonNumber: 1,
          title: '第 1 季',
          episodes: [makeBlankEpisode(1, 1, { title: '第1集' })],
        },
      ];
    }
  }

  const nextActiveSeason =
    nextSeasons.find((s) => s.id === committed.activeSeasonId) ?? nextSeasons[0];
  const nextActiveEpisode =
    nextActiveSeason.episodes.find((e) => e.id === committed.activeEpisodeId) ??
    nextActiveSeason.episodes[0];

  return {
    project: projectActiveEpisode(committed, nextSeasons, nextActiveSeason.id, nextActiveEpisode.id),
    deletedCount,
  };
}

export function applyActiveEpisodeContent(
  project: DramaProject,
  content: {
    scriptSummary?: string;
    shots: ShotItem[];
    mergeLocationIds?: boolean;
    status?: EpisodeItem['status'];
    musicPlan?: EpisodeItem['musicPlan'];
  },
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const validLocIds = new Set(committed.locations.map((l) => l.id));
  const { scenes, shots } = deriveScenesFromShots(content.shots, committed.locations);
  const activeSeasonId = committed.activeSeasonId!;
  const activeEpisodeId = committed.activeEpisodeId!;

  const nextSeasons = committed.seasons!.map((s) => {
    if (s.id !== activeSeasonId) return s;
    return {
      ...s,
      episodes: s.episodes.map((ep) => {
        if (ep.id !== activeEpisodeId) return ep;
        const nextLocationIds =
          content.mergeLocationIds === false
            ? ep.locationIds.filter((id) => validLocIds.has(id))
            : collectEpisodeLocationIds(scenes, shots, validLocIds, ep.locationIds);
        const nextStatus: EpisodeItem['status'] =
          content.status ??
          (ep.lastExportPath
            ? 'produced'
            : shots.length > 0 && ep.status === 'planned'
              ? 'drafted'
              : ep.status);
        return {
          ...ep,
          scriptSummary: content.scriptSummary ?? ep.scriptSummary,
          musicPlan: content.musicPlan ?? ep.musicPlan,
          scenes,
          shots,
          locationIds: nextLocationIds,
          status: nextStatus,
        };
      }),
    };
  });

  return projectActiveEpisode(committed, nextSeasons, activeSeasonId, activeEpisodeId);
}

export function toggleEpisodeLocation(
  project: DramaProject,
  locationId: string,
  forceAdd?: boolean,
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const validLocIds = new Set(committed.locations.map((l) => l.id));
  if (!validLocIds.has(locationId)) return committed;

  const activeSeasonId = committed.activeSeasonId!;
  const activeEpisodeId = committed.activeEpisodeId!;
  const nextSeasons = committed.seasons!.map((s) => {
    if (s.id !== activeSeasonId) return s;
    return {
      ...s,
      episodes: s.episodes.map((ep) => {
        if (ep.id !== activeEpisodeId) return ep;
        const has = ep.locationIds.includes(locationId);
        let nextIds: string[];
        if (forceAdd === true) {
          nextIds = has ? ep.locationIds : [...ep.locationIds, locationId];
        } else if (forceAdd === false) {
          nextIds = ep.locationIds.filter((id) => id !== locationId);
        } else {
          nextIds = has
            ? ep.locationIds.filter((id) => id !== locationId)
            : [...ep.locationIds, locationId];
        }
        return { ...ep, locationIds: nextIds };
      }),
    };
  });

  return projectActiveEpisode(committed, nextSeasons, activeSeasonId, activeEpisodeId);
}

export function addSceneToActiveEpisode(
  project: DramaProject,
  input?: { title?: string; locationId?: string },
): { project: DramaProject; scene: SceneItem } {
  const committed = commitActiveEpisodeToSeasons(project);
  const validLocIds = new Set(committed.locations.map((l) => l.id));
  const locId = input?.locationId && validLocIds.has(input.locationId) ? input.locationId : undefined;
  const loc = locId ? committed.locations.find((l) => l.id === locId) : undefined;

  const curScenes = committed.scenes ?? [];
  const nextIndex = curScenes.length + 1;
  const scene: SceneItem = {
    id: makeUid('scene'),
    index: nextIndex,
    title: input?.title?.trim() || loc?.name || `第${nextIndex}场`,
    locationId: loc?.id,
    timeOfDay: loc?.timeOfDay,
  };

  let nextProject: DramaProject = {
    ...committed,
    scenes: [...curScenes, scene],
  };
  nextProject = commitActiveEpisodeToSeasons(nextProject);
  if (loc?.id) {
    nextProject = toggleEpisodeLocation(nextProject, loc.id, true);
  }
  return { project: nextProject, scene };
}

export function updateSceneInActiveEpisode(
  project: DramaProject,
  sceneId: string,
  patch: Partial<Pick<SceneItem, 'title' | 'locationId' | 'summary' | 'timeOfDay'>>,
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const validLocIds = new Set(committed.locations.map((l) => l.id));
  const prevScene = (committed.scenes ?? []).find((sc) => sc.id === sceneId);
  if (!prevScene) return committed;

  const hasLocPatch = Object.prototype.hasOwnProperty.call(patch, 'locationId');
  const nextLocId =
    hasLocPatch && patch.locationId && validLocIds.has(patch.locationId)
      ? patch.locationId
      : hasLocPatch
        ? undefined
        : prevScene.locationId;

  const nextScenes = (committed.scenes ?? []).map((sc) =>
    sc.id !== sceneId
      ? sc
      : {
          ...sc,
          ...patch,
          locationId: nextLocId,
        },
  );

  const nextShots = hasLocPatch
    ? (committed.shots ?? []).map((sh) => {
        if (sh.sceneId !== sceneId) return sh;
        if (!sh.locationId || sh.locationId === prevScene.locationId) {
          return { ...sh, locationId: nextLocId };
        }
        return sh;
      })
    : committed.shots;

  let nextProject = commitActiveEpisodeToSeasons({
    ...committed,
    scenes: nextScenes,
    shots: nextShots,
  });
  if (hasLocPatch && nextLocId) {
    nextProject = toggleEpisodeLocation(nextProject, nextLocId, true);
  }
  return nextProject;
}

export function deleteSceneFromActiveEpisode(
  project: DramaProject,
  sceneId: string,
): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const nextScenes = (committed.scenes ?? [])
    .filter((sc) => sc.id !== sceneId)
    .map((sc, i) => ({ ...sc, index: i + 1 }));
  const nextShots = (committed.shots ?? []).map((sh) =>
    sh.sceneId === sceneId ? { ...sh, sceneId: undefined } : sh,
  );
  return commitActiveEpisodeToSeasons({
    ...committed,
    scenes: nextScenes,
    shots: nextShots,
  });
}

export function removeGlobalLocation(project: DramaProject, locationId: string): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const nextLocations = committed.locations.filter((l) => l.id !== locationId);
  const nextSeasons = committed.seasons!.map((s) => ({
    ...s,
    episodes: s.episodes.map((ep) => ({
      ...ep,
      locationIds: ep.locationIds.filter((id) => id !== locationId),
      scenes: ep.scenes.map((sc) =>
        sc.locationId === locationId ? { ...sc, locationId: undefined } : sc,
      ),
      shots: ep.shots.map((sh) =>
        sh.locationId === locationId ? { ...sh, locationId: undefined } : sh,
      ),
    })),
  }));
  return projectActiveEpisode(
    { ...committed, locations: nextLocations },
    nextSeasons,
    committed.activeSeasonId!,
    committed.activeEpisodeId!,
  );
}

export function removeGlobalCharacter(project: DramaProject, characterId: string): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const removedCharacter = committed.characters.find((c) => c.id === characterId);
  const nextCharacters = committed.characters.filter((c) => c.id !== characterId);
  const detachSpeaker = <T extends { speakerId: string; speakerName: string }>(line: T): T => {
    const matches =
      line.speakerId === characterId ||
      (Boolean(removedCharacter?.name) && line.speakerName === removedCharacter?.name);
    return matches ? { ...line, speakerId: '' } : line;
  };
  const nextSeasons = committed.seasons!.map((s) => ({
    ...s,
    episodes: s.episodes.map((ep) => ({
      ...ep,
      shots: ep.shots.map((sh) => ({
        ...sh,
        characterIds: sh.characterIds.filter((id) => id !== characterId),
        dialogue: sh.dialogue ? detachSpeaker(sh.dialogue) : sh.dialogue,
        dialogueLines: sh.dialogueLines?.map(detachSpeaker),
      })),
    })),
  }));
  return projectActiveEpisode(
    { ...committed, characters: nextCharacters },
    nextSeasons,
    committed.activeSeasonId!,
    committed.activeEpisodeId!,
  );
}

export function pruneDanglingAssetRefs(project: DramaProject): DramaProject {
  const committed = commitActiveEpisodeToSeasons(project);
  const validLocIds = new Set(committed.locations.map((l) => l.id));
  const validCharIds = new Set(committed.characters.map((c) => c.id));
  const nextSeasons = committed.seasons!.map((s) => ({
    ...s,
    episodes: s.episodes.map((ep) => ({
      ...ep,
      locationIds: ep.locationIds.filter((id) => validLocIds.has(id)),
      scenes: ep.scenes.map((sc) =>
        sc.locationId && !validLocIds.has(sc.locationId) ? { ...sc, locationId: undefined } : sc,
      ),
      shots: ep.shots.map((sh) => ({
        ...sh,
        locationId: sh.locationId && validLocIds.has(sh.locationId) ? sh.locationId : undefined,
        characterIds: sh.characterIds.filter((cid) => validCharIds.has(cid)),
      })),
    })),
  }));
  return projectActiveEpisode(
    committed,
    nextSeasons,
    committed.activeSeasonId!,
    committed.activeEpisodeId!,
  );
}
