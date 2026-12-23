import { contextBridge, ipcRenderer } from 'electron';
import type { CineForgeBridge, TaskProgressEvent } from '../shared/types';

const api: CineForgeBridge = {
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  pickFile: (options) => ipcRenderer.invoke('dialog:pickFile', options),
  pickFiles: (options) => ipcRenderer.invoke('dialog:pickFiles', options),
  pickDirectory: (title) => ipcRenderer.invoke('dialog:pickDir', title),
  openPathInShell: (target, projectId) => ipcRenderer.invoke('shell:openPath', target, projectId),
  toMediaUrl: (projectId, relPath) => {
    const cleanRel = relPath.replace(/^[/\\]+/, '').replace(/\\/g, '/');
    return `cineforge://media/${encodeURIComponent(projectId)}/${cleanRel
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`;
  },
  toLocalPipelineUrl: (absPath) =>
    `cineforge://pipeline?path=${encodeURIComponent(absPath.replace(/\\/g, '/'))}`,
  getPipelineSnapshot: (productionDir) =>
    ipcRenderer.invoke('pipeline:snapshot', productionDir),
  scanMusicLibraries: (projectId) =>
    ipcRenderer.invoke('music:scanLibraries', projectId),
  updateMusicTrackGroups: (projectId, libraryId, trackId, groupIds) =>
    ipcRenderer.invoke('music:updateTrackGroups', projectId, libraryId, trackId, groupIds),
  importMusicTracks: (projectId, input) =>
    ipcRenderer.invoke('music:importTracks', projectId, input),
  removeMusicTrack: (projectId, libraryId, trackId, options) =>
    ipcRenderer.invoke('music:removeTrack', projectId, libraryId, trackId, options),
  getStableAudioStatus: () => ipcRenderer.invoke('music:stableAudioStatus'),
  startStableAudioRuntime: () => ipcRenderer.invoke('music:startStableAudioRuntime'),
  generateMusicTrack: (input) => ipcRenderer.invoke('music:generateTrack', input),
  renderPreviewMusicBed: (projectId) =>
    ipcRenderer.invoke('music:renderPreviewBed', projectId),
  syncEditTimeline: (projectId) =>
    ipcRenderer.invoke('pipeline:syncEditTimeline', projectId),
  getBiblePlan: (productionDir) => ipcRenderer.invoke('bible:plan', productionDir),
  generateBibleAssets: (input) => ipcRenderer.invoke('bible:generate', input),
  removeBibleOwner: (input) => ipcRenderer.invoke('bible:removeOwner', input),
  syncBiblePlanToProject: (projectId, productionDir) =>
    ipcRenderer.invoke('bible:syncProject', projectId, productionDir),

  listProjects: () => ipcRenderer.invoke('projects:list'),
  createProject: (input) => ipcRenderer.invoke('projects:create', input),
  getProject: (projectId) => ipcRenderer.invoke('projects:get', projectId),
  saveProject: (project) => ipcRenderer.invoke('projects:save', project),
  selectEpisode: (projectId, seasonId, episodeId) =>
    ipcRenderer.invoke('projects:selectEpisode', projectId, seasonId, episodeId),
  mergeLegacySeries: (primaryProjectId) =>
    ipcRenderer.invoke('projects:mergeLegacySeries', primaryProjectId),
  duplicateProject: (projectId) => ipcRenderer.invoke('projects:duplicate', projectId),
  deleteProject: (projectId) => ipcRenderer.invoke('projects:delete', projectId),
  openProjectDirectory: (projectId) => ipcRenderer.invoke('projects:openDirectory', projectId),
  importPipelineProject: (productionDir) =>
    ipcRenderer.invoke('projects:importPipeline', productionDir),
  importMediaAsset: (projectId, targetDir, sourceAbsPath, prefix) =>
    ipcRenderer.invoke('projects:importAsset', projectId, targetDir, sourceAbsPath, prefix),

  getGpuStatus: () => ipcRenderer.invoke('engines:gpuStatus'),
  getFfmpegStatus: () => ipcRenderer.invoke('engines:ffmpegStatus'),
  listWindowsVoices: () => ipcRenderer.invoke('engines:windowsVoices'),
  startLlamaServer: () => ipcRenderer.invoke('engines:startLlama'),
  stopLlamaServer: () => ipcRenderer.invoke('engines:stopLlama'),
  testLlmConnection: () => ipcRenderer.invoke('engines:testLlm'),
  inspectComfy: () => ipcRenderer.invoke('engines:inspectComfy'),
  getH3RuntimeStatus: () => ipcRenderer.invoke('engines:getH3RuntimeStatus'),
  installH3Runtime: (options) => ipcRenderer.invoke('engines:installH3Runtime', options),
  startComfyRuntime: () => ipcRenderer.invoke('engines:startComfy'),
  testTtsPreview: (text, voiceSettings, projectId) =>
    ipcRenderer.invoke('engines:testTts', text, voiceSettings, projectId),

  generateBlueprintAndBible: (input) => ipcRenderer.invoke('workflow:generateBlueprint', input),
  generateStoryboardShots: (projectId) => ipcRenderer.invoke('workflow:generateStoryboard', projectId),
  refineSingleShot: (projectId, shotId, instruction) =>
    ipcRenderer.invoke('workflow:refineShot', projectId, shotId, instruction),
  generateCharacterSheet: (projectId, characterId, engine) =>
    ipcRenderer.invoke('workflow:generateCharSheet', projectId, characterId, engine),
  generateLocationSheet: (projectId, locationId, engine) =>
    ipcRenderer.invoke('workflow:generateLocSheet', projectId, locationId, engine),
  generateAllBibleAssets: (projectId) =>
    ipcRenderer.invoke('workflow:generateAllBibleAssets', projectId),
  generateShotMedia: (projectId, shotId, mode) =>
    ipcRenderer.invoke('workflow:generateShotMedia', projectId, shotId, mode),
  generateBatchMedia: (projectId, kind, options) =>
    ipcRenderer.invoke('workflow:generateBatchMedia', projectId, kind, options),
  importNativeVideos: (projectId, filePaths, options) =>
    ipcRenderer.invoke('workflow:importNativeVideos', projectId, filePaths, options),
  scanNativeVideoFolder: (dirPath) =>
    ipcRenderer.invoke('media:scanNativeFolder', dirPath),
  syncNativeMasters: (projectId, options) =>
    ipcRenderer.invoke('workflow:syncNativeMasters', projectId, options),
  autoProduceDrama: (projectId, blueprintInput, options) =>
    ipcRenderer.invoke('workflow:autoProduceDrama', projectId, blueprintInput, options),
  planSeasonOutline: (projectId, input) =>
    ipcRenderer.invoke('workflow:planSeasonOutline', projectId, input),
  aiEditScript: (projectId, instruction) =>
    ipcRenderer.invoke('workflow:aiEditScript', projectId, instruction),
  generateEpisode: (sourceProjectId, input) =>
    ipcRenderer.invoke('workflow:generateEpisode', sourceProjectId, input),
  batchProduceSeason: (sourceProjectId, input) =>
    ipcRenderer.invoke('workflow:batchProduceSeason', sourceProjectId, input),
  deleteEpisode: (sourceProjectId, seasonNumber, episodeNumber) =>
    ipcRenderer.invoke('workflow:deleteEpisode', sourceProjectId, seasonNumber, episodeNumber),
  deleteSeason: (sourceProjectId, seasonNumber, deleteAllEpisodes) =>
    ipcRenderer.invoke('workflow:deleteSeason', sourceProjectId, seasonNumber, deleteAllEpisodes),
  testSdLocalImage: () => ipcRenderer.invoke('engines:testSdLocal'),
  generateCharacter: (projectId, input) =>
    ipcRenderer.invoke('workflow:generateCharacter', projectId, input),
  generateVoicePreviewLine: (projectId, characterId) =>
    ipcRenderer.invoke('workflow:generateVoicePreviewLine', projectId, characterId),
  synthesizeShotVoice: (projectId, shotId, lineId) =>
    ipcRenderer.invoke('workflow:synthShotVoice', projectId, shotId, lineId),
  synthesizeBatchVoices: (projectId) =>
    ipcRenderer.invoke('workflow:synthBatchVoices', projectId),
  alignShotDialogue: (projectId, shotId) =>
    ipcRenderer.invoke('workflow:alignShotDialogue', projectId, shotId),
  generateSubShotKeyframe: (projectId, shotId, subShotIndex) =>
    ipcRenderer.invoke('workflow:generateSubShotKeyframe', projectId, shotId, subShotIndex),
  alignEpisodeDialogues: (projectId, options) =>
    ipcRenderer.invoke('workflow:alignEpisodeDialogues', projectId, options),
  renderFinalVideo: (projectId, quality) =>
    ipcRenderer.invoke('workflow:renderFinal', projectId, quality),
  exportSubtitlesAndFcpxml: (projectId) => ipcRenderer.invoke('workflow:exportSubsFcpxml', projectId),
  cancelActiveTask: (taskId) => ipcRenderer.invoke('tasks:cancel', taskId),
  onTaskProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: TaskProgressEvent) => {
      listener(payload);
    };
    ipcRenderer.on('task:progress', handler);
    return () => ipcRenderer.removeListener('task:progress', handler);
  },
};

contextBridge.exposeInMainWorld('cineforge', api);
