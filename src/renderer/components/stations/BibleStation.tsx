import {
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Images,
  Maximize2,
  Lock,
  Plus,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import { useRef, useState } from 'react';
import {
  BibleCharacterSlotGrid,
  BibleLocationSlotGrid,
  BibleOwnerSlotGrid,
  BiblePipelinePanel,
  BiblePropSlotGrid,
  useBibleStudio,
} from '../PipelinePanels';
import { ImageLightbox, type ImagePreviewState } from '../ImageLightbox';
import {
  CHARACTER_AGE_GROUPS,
  EMOTION_PRESETS,
  QWEN3_TTS_SPEAKERS,
  buildDefaultVoicePreviewLine,
  inferCharacterAgeGroup,
  inferCharacterGender,
  resolveCharacterLockedVoice,
} from '../../../shared/presets';
import { adaptVisualAnchorsForProfile } from '../../../shared/promptCompiler';
import {
  getActiveHierarchy,
  removeGlobalCharacter,
  removeGlobalLocation,
  toggleEpisodeLocation,
} from '../../../shared/projectHierarchy';
import type {
  CharacterAgeGroup,
  CharacterAsset,
  CharacterGender,
  DialogueEmotion,
  DramaProject,
  EngineSettings,
  GenerateCharacterInput,
  LocationAsset,
  PropAsset,
} from '../../../shared/types';

interface BibleStationProps {
  project: DramaProject;
  settings: EngineSettings;
  onUpdateProject: (next: DramaProject) => Promise<void>;
  onGenerateCharacter: (
    input: GenerateCharacterInput,
  ) => Promise<{ characterId?: string } | void>;
  onGenerateVoicePreviewLine: (characterId: string) => Promise<void>;
  onGenerateCharSheet: (characterId: string, engine: 'auto' | 'sd_local' | 'comfy' | 'animatic') => Promise<void>;
  onGenerateLocSheet: (locationId: string, engine: 'auto' | 'sd_local' | 'comfy' | 'animatic') => Promise<void>;
  onGenerateAllBibleAssets: () => Promise<void>;
  onRegenerateStoryboard: () => Promise<void>;
  onFlushPendingSave?: () => Promise<void>;
  onGoNext: () => void;
  activeTaskId?: string | null;
  onCancelActiveTask?: (taskId: string) => void;
}

const ARCHETYPE_CHIPS: Array<{
  label: string;
  brief: string;
  gender: CharacterGender;
  ageGroup: CharacterAgeGroup;
  role: CharacterAsset['role'];
}> = [
  { label: '萌娃男童', brief: '8岁古灵精怪小道童，天真仗义又机敏', gender: 'male', ageGroup: 'child', role: 'supporting' },
  { label: '软萌女童', brief: '7岁奶甜懂事小女孩，豪门走失的小小姐', gender: 'female', ageGroup: 'child', role: 'supporting' },
  { label: '热血少年', brief: '16岁倔强不屈的武道少年，满腔热血', gender: 'male', ageGroup: 'teen', role: 'protagonist' },
  { label: '灵动少女', brief: '16岁俏皮灵动少女，嘴硬心软敢爱敢恨', gender: 'female', ageGroup: 'teen', role: 'supporting' },
  { label: '冷面霸总', brief: '28岁隐世财阀男主，沉稳克制气场逼人', gender: 'male', ageGroup: 'young', role: 'protagonist' },
  { label: '御姐女主', brief: '26岁果决霸气女总裁，冷静干练', gender: 'female', ageGroup: 'young', role: 'protagonist' },
  { label: '中年硬汉', brief: '45岁重情稳重中年父亲，默默扛起家族', gender: 'male', ageGroup: 'middle', role: 'supporting' },
  { label: '端庄贵妇', brief: '44岁温婉大气豪门夫人，气度不凡', gender: 'female', ageGroup: 'middle', role: 'supporting' },
  { label: '白发老祖', brief: '72岁白发仙宗老祖，威严深沉深不可测', gender: 'male', ageGroup: 'elder', role: 'supporting' },
  { label: '慈祥太后', brief: '70岁银发家族老太太，慈祥却火眼金睛', gender: 'female', ageGroup: 'elder', role: 'supporting' },
];

export function BibleStation({
  project,
  settings,
  onUpdateProject,
  onGenerateCharacter,
  onGenerateVoicePreviewLine,
  onGenerateCharSheet,
  onGenerateLocSheet,
  onGenerateAllBibleAssets,
  onRegenerateStoryboard,
  onFlushPendingSave,
  onGoNext,
  activeTaskId,
  onCancelActiveTask,
}: BibleStationProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [aiCharBrief, setAiCharBrief] = useState('');
  const [aiCharGender, setAiCharGender] = useState<CharacterGender | 'auto'>('auto');
  const [aiCharAgeGroup, setAiCharAgeGroup] = useState<CharacterAgeGroup | 'auto'>('auto');
  const [aiCharRole, setAiCharRole] = useState<CharacterAsset['role'] | undefined>(undefined);
  const [aiCharGenPortrait, setAiCharGenPortrait] = useState(true);
  const [expandedCharIds, setExpandedCharIds] = useState<Record<string, boolean>>({});
  const [imagePreview, setImagePreview] = useState<ImagePreviewState | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const bibleStudio = useBibleStudio({
    productionDir: project.pipeline?.productionDir,
    projectId: project.id,
    characters: project.characters,
    locations: project.locations,
    props: project.props ?? [],
    onProjectChanged: onUpdateProject,
    onBeforeSync: onFlushPendingSave,
  });

  const updateChar = async (charId: string, updater: (c: CharacterAsset) => CharacterAsset) => {
    const characters = project.characters.map((c) => {
      if (c.id !== charId) return c;
      const updated = updater(c);
      const compiledPromptEn = [
        updated.visualAnchors.ageAndBuild,
        updated.visualAnchors.faceAndHair,
        updated.visualAnchors.outfit,
        updated.visualAnchors.signatureItem,
      ]
        .filter(Boolean)
        .join(', ');
      return {
        ...updated,
        visualAnchors: { ...updated.visualAnchors, compiledPromptEn },
      };
    });
    await onUpdateProject({ ...project, characters });
  };

  const updateLoc = async (locId: string, updater: (l: LocationAsset) => LocationAsset) => {
    const locations = project.locations.map((l) => (l.id === locId ? updater(l) : l));
    await onUpdateProject({ ...project, locations });
  };

  const updateProp = async (propId: string, updater: (p: PropAsset) => PropAsset) => {
    const props = (project.props ?? []).map((p) => (p.id === propId ? updater(p) : p));
    await onUpdateProject({ ...project, props });
  };

  const handleImportCharImage = async (charId: string) => {
    const abs = await window.cineforge.pickFile({
      title: '选择角色定妆参考图',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'characters', abs, charId);
    await updateChar(charId, (c) => ({ ...c, referenceImagePath: rel, locked: true }));
  };

  const handleImportRefAudio = async (charId: string) => {
    const abs = await window.cineforge.pickFile({
      title: '选择 3~10 秒标准普通话参考声音 WAV/MP3（内置 Qwen3-TTS-Base 零样本声纹克隆锁角）',
      filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'audio', abs, `ref_${charId}`);
    await updateChar(charId, (c) => ({ ...c, voice: { ...c.voice, refAudioPath: rel } }));
  };

  const handlePreviewVoice = async (char: CharacterAsset) => {
    setBusyId(`voice_${char.id}`);
    try {
      const locked = resolveCharacterLockedVoice(char);
      const sampleText =
        char.voice.previewText?.trim() || buildDefaultVoicePreviewLine(char, project);
      const res = await window.cineforge.testTtsPreview(
        sampleText,
        {
          ...char.voice,
          speakerId: locked.speakerId,
          gender: locked.gender,
          ageGroup: locked.ageGroup,
        },
        project.id,
      );
      if (audioRef.current) {
        audioRef.current.src = res.audioDataUrl;
        await audioRef.current.play();
      }
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteCharacter = async (character: CharacterAsset) => {
    const linkedShotCount = project.shots.filter(
      (shot) =>
        shot.characterIds.includes(character.id) ||
        shot.dialogue?.speakerId === character.id ||
        shot.dialogue?.speakerName === character.name ||
        shot.dialogueLines?.some(
          (line) => line.speakerId === character.id || line.speakerName === character.name,
        ),
    ).length;
    const ownerItems = bibleStudio?.characterItems(character) ?? [];
    const ownerIds = Array.from(new Set(ownerItems.map((item) => item.ownerId)));
    const bibleCount = ownerItems.length;
    const message =
      `确定删除角色「${character.name}」吗？\n\n` +
      `• 将从角色库和 ${linkedShotCount} 个关联镜头的角色绑定中移除；\n` +
      '• 已有台词文本和配音文件会保留，但会解除与该角色音色/档案的绑定；\n' +
      (bibleCount > 0
        ? `• ${bibleCount} 个 Qwen 美术槽位会从清单移除，图片归档到 bible-local/removed，不会永久删除；\n`
        : '') +
      '\n此操作可通过重新生成/导入恢复角色资料，但已解除的绑定需要重新指定。';

    if (!window.confirm(message)) return;

    try {
      await onFlushPendingSave?.();
      await onUpdateProject(removeGlobalCharacter(project, character.id));
      if (bibleStudio && project.pipeline?.productionDir) {
        for (const ownerId of ownerIds) {
          await bibleStudio.removeOwnerGroup({
            category: 'characters',
            ownerId,
            ownerName: character.name,
            itemCount: ownerItems.filter((item) => item.ownerId === ownerId).length,
            skipConfirm: true,
          });
        }
      }
    } catch (err) {
      window.alert(err instanceof Error ? `删除角色失败：${err.message}` : '删除角色失败');
    }
  };

  const applyProfileSwitch = (
    c: CharacterAsset,
    nextGender: CharacterGender,
    nextAgeGroup: CharacterAgeGroup,
    overrideSpeakerId?: string,
  ): CharacterAsset => {
    const prevGender = inferCharacterGender(c);
    const prevAge = inferCharacterAgeGroup(c);
    const prevDefaultLine = buildDefaultVoicePreviewLine(c, project);
    const anchorsChanged = prevGender !== nextGender || prevAge !== nextAgeGroup;
    const nextChar: CharacterAsset = {
      ...c,
      gender: nextGender,
      ageGroup: nextAgeGroup,
      visualAnchors: anchorsChanged
        ? adaptVisualAnchorsForProfile(c.visualAnchors, nextGender, nextAgeGroup)
        : c.visualAnchors,
      seed: anchorsChanged ? 100000 + Math.floor(Math.random() * 890000) : c.seed,
      voice: overrideSpeakerId ? { ...c.voice, speakerId: overrideSpeakerId } : c.voice,
    };
    const nextLocked = resolveCharacterLockedVoice(nextChar);
    const syncedChar: CharacterAsset = {
      ...nextChar,
      gender: nextLocked.gender,
      ageGroup: nextLocked.ageGroup,
      voice: { ...nextChar.voice, speakerId: nextLocked.speakerId },
    };
    const shouldRefreshPreview =
      !c.voice.previewText?.trim() || c.voice.previewText.trim() === prevDefaultLine;
    return {
      ...syncedChar,
      voice: {
        ...syncedChar.voice,
        previewText: shouldRefreshPreview
          ? buildDefaultVoicePreviewLine(syncedChar, project)
          : c.voice.previewText,
      },
    };
  };

  const handleAddChar = async () => {
    const idx = project.characters.length + 1;
    const isFemale = idx % 2 === 0;
    const newChar: CharacterAsset = {
      id: `char_${Date.now().toString(36)}`,
      name: `新角色 ${idx}`,
      role: 'supporting',
      gender: isFemale ? 'female' : 'male',
      ageGroup: 'young',
      bio: '输入一句话性格外貌，点右侧「AI 补全资料」即可自动填写',
      visualAnchors: {
        ageAndBuild: isFemale
          ? '25-year-old Chinese woman, graceful slender build'
          : '27-year-old Chinese man, calm athletic build',
        faceAndHair: 'clean dark hair, dark eyes, expressive features',
        outfit: 'modern cinematic attire',
        signatureItem: 'minimalist accessory',
        compiledPromptEn: isFemale
          ? '25-year-old Chinese woman, graceful slender build, clean dark hair, dark eyes, expressive features, modern cinematic attire, minimalist accessory'
          : '27-year-old Chinese man, calm athletic build, clean dark hair, dark eyes, expressive features, modern cinematic attire, minimalist accessory',
      },
      voice: {
        speakerId: isFemale ? 'cn_sweet_female' : 'cn_boss_deep',
        rate: 1.0,
        defaultEmotion: 'neutral',
      },
      seed: 100000 + Math.floor(Math.random() * 800000),
      locked: true,
    };
    newChar.voice.previewText = buildDefaultVoicePreviewLine(newChar, project);
    await onUpdateProject({ ...project, characters: [...project.characters, newChar] });
  };

  const handleAddLoc = async () => {
    const newLoc: LocationAsset = {
      id: `loc_${Date.now().toString(36)}`,
      name: `新场景 ${project.locations.length + 1}`,
      timeOfDay: '黄昏 · 电影光影',
      atmosphere: '',
      visualPromptEn: '',
      locked: true,
    };
    const updated = toggleEpisodeLocation(
      { ...project, locations: [...project.locations, newLoc] },
      newLoc.id,
      true,
    );
    await onUpdateProject(updated);
  };

  const handleImportLocImage = async (locId: string) => {
    const abs = await window.cineforge.pickFile({
      title: '选择场景母图参考图',
      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    });
    if (!abs) return;
    const rel = await window.cineforge.importMediaAsset(project.id, 'locations', abs, locId);
    await updateLoc(locId, (l) => ({ ...l, referenceImagePath: rel, locked: true }));
  };

  const handleDeleteLoc = async (locId: string) => {
    await onUpdateProject(removeGlobalLocation(project, locId));
  };

  const handleApplyLocToAllShots = async (locId: string) => {
    const nextShots = project.shots.map((s) => ({ ...s, locationId: locId }));
    await onUpdateProject(toggleEpisodeLocation({ ...project, shots: nextShots }, locId, true));
  };

  const hasAiImageEngine = settings.sdLocal.enabled || settings.comfy.enabled;
  const usesProfessionalBibleStudio = Boolean(project.pipeline?.productionDir);
  const { seasons, season: activeSeason, episode: activeEpisode } = getActiveHierarchy(project);
  const totalEpisodes = seasons.reduce((acc, s) => acc + s.episodes.length, 0);
  const propCount =
    (project.props?.length ?? 0) + (bibleStudio?.unmatchedPropGroups.length ?? 0);

  return (
    <div className="station-scroll">
      <audio ref={audioRef} hidden />

      <div className="section-header">
        <div>
          <h2 className="section-title">第 2 站 · 角色视觉圣经与声线定妆（防换脸核心）</h2>
          <p className="section-sub">
            先锁死角色外貌锚点、真实 AI 定妆照与专属声线，再进入分镜台生成，彻底告别「换个镜头就变脸」
          </p>
        </div>
        <div style={{ display: 'flex', gap: 10 }}>
          {!usesProfessionalBibleStudio && (
            <button
              type="button"
              className="btn btn-amber"
              disabled={Boolean(busyId)}
              onClick={async () => {
                setBusyId('all_bible');
                try {
                  await onGenerateAllBibleAssets();
                } finally {
                  setBusyId(null);
                }
              }}
            >
              <Sparkles size={14} />
              {busyId === 'all_bible' ? '批量出图中...' : '一键生成全部定妆照与场景照'}
            </button>
          )}
          <button
            type="button"
            className="btn"
            disabled={Boolean(busyId)}
            onClick={async () => {
              setBusyId('regen');
              try {
                await onRegenerateStoryboard();
              } finally {
                setBusyId(null);
              }
            }}
          >
            <Wand2 size={14} /> 重算本集分镜 (S{activeSeason.seasonNumber}·E{activeEpisode.episodeNumber})
          </button>
          <button type="button" className="btn" onClick={onGoNext}>
            进入分镜台 <ArrowRight size={14} />
          </button>
        </div>
      </div>

      <BiblePipelinePanel controller={bibleStudio} />

      {/* Characters Section */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 10,
        }}
      >
        <strong style={{ fontSize: 14 }}>
          全局角色库（全剧 {seasons.length} 季 {totalEpisodes} 集共享 · {project.characters.length}）
        </strong>
        <button type="button" className="btn btn-sm btn-ghost" onClick={handleAddChar}>
          <Plus size={13} /> 手动空白角色
        </button>
      </div>

      {/* One-Click AI Character Generator Bar */}
      <div className="card" style={{ marginBottom: 16, display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <strong style={{ fontSize: 13 }}>
            <Sparkles size={13} color="#e5a93c" style={{ verticalAlign: -2, marginRight: 5 }} />
            AI 一键生成角色（无需繁琐填写英文，自动包办人设 + 外貌 + 年龄声线 + 试听台词）
          </strong>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-secondary)', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={aiCharGenPortrait}
              onChange={(e) => setAiCharGenPortrait(e.target.checked)}
            />
            {usesProfessionalBibleStudio
              ? '生成资料后快速出一张定妆照；三视图/表情/服化稍后手动补全'
              : '生成资料后自动出定妆照'}
          </label>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {ARCHETYPE_CHIPS.map((chip) => (
            <button
              key={chip.label}
              type="button"
              className={`choice-chip ${aiCharBrief === chip.brief ? 'active' : ''}`}
              style={{ padding: '4px 9px', fontSize: 11.5 }}
              onClick={() => {
                setAiCharBrief(chip.brief);
                setAiCharGender(chip.gender);
                setAiCharAgeGroup(chip.ageGroup);
                setAiCharRole(chip.role);
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 240 }}
            placeholder="一句话描述角色（如：8岁古灵精怪小道童 / 72岁白发仙宗老祖 / 44岁温柔却护短的豪门母亲）"
            value={aiCharBrief}
            onChange={(e) => {
              setAiCharBrief(e.target.value);
              setAiCharRole(undefined);
            }}
          />
          <select
            className="select"
            style={{ width: 92 }}
            value={aiCharGender}
            onChange={(e) => setAiCharGender(e.target.value as CharacterGender | 'auto')}
          >
            <option value="auto">性别自动</option>
            <option value="male">男</option>
            <option value="female">女</option>
          </select>
          <select
            className="select"
            style={{ width: 152 }}
            value={aiCharAgeGroup}
            onChange={(e) => setAiCharAgeGroup(e.target.value as CharacterAgeGroup | 'auto')}
          >
            <option value="auto">年龄段自动识别</option>
            {(Object.keys(CHARACTER_AGE_GROUPS) as CharacterAgeGroup[]).map((ag) => (
              <option key={ag} value={ag}>
                {CHARACTER_AGE_GROUPS[ag].label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-amber"
            disabled={!aiCharBrief.trim() || Boolean(busyId)}
            onClick={async () => {
              setBusyId('ai_gen_char');
              try {
                const result = await onGenerateCharacter({
                  brief: aiCharBrief.trim(),
                  gender: aiCharGender,
                  ageGroup: aiCharAgeGroup,
                  role: aiCharRole,
                  generatePortrait:
                    aiCharGenPortrait && !usesProfessionalBibleStudio,
                });
                if (
                  usesProfessionalBibleStudio &&
                  aiCharGenPortrait &&
                  result?.characterId &&
                  bibleStudio
                ) {
                  const imageResult = await bibleStudio.runGeneration({
                    target: 'portraits',
                    characterId: result.characterId,
                    busyKey: `owner:${result.characterId}`,
                  });
                  if (imageResult?.cancelled) return;
                }
                setAiCharBrief('');
                setAiCharRole(undefined);
              } catch (err) {
                if (!(err instanceof Error && /cancel|abort|取消/i.test(err.message))) {
                  throw err;
                }
              } finally {
                setBusyId(null);
              }
            }}
          >
            <Sparkles size={13} /> {busyId === 'ai_gen_char' ? '正在生成角色...' : 'AI 一键生成角色'}
          </button>
          {busyId === 'ai_gen_char' && activeTaskId && onCancelActiveTask && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => onCancelActiveTask(activeTaskId)}
              title="立即中止当前资料或定妆图生成；已完成的文件会保留"
            >
              <Square size={12} /> 取消生成
            </button>
          )}
        </div>
      </div>

      <div className="bible-grid" style={{ marginBottom: 22 }}>
        {project.characters.map((char) => {
          const bibleItems = bibleStudio?.characterItems(char) ?? [];
          const qwenPortrait = bibleItems.find(
            (item) => item.kind === 'portrait' && item.exists,
          );
          const referenceMatchesQwenPortrait =
            Boolean(qwenPortrait) &&
            char.referenceImagePath
              ?.replace(/\\/g, '/')
              .includes(qwenPortrait!.relPath.replace(/\\/g, '/'));
          const showLegacyPortrait = !qwenPortrait || !referenceMatchesQwenPortrait;
          const portraitExists = Boolean(qwenPortrait);
          const sheetItems = bibleItems.filter((item) => item.kind !== 'portrait');
          const missingSheetCount = sheetItems.filter((item) => !item.exists).length;
          const sheetsComplete = sheetItems.length > 0 && missingSheetCount === 0;
          const allBibleItemsExist = portraitExists && sheetsComplete;
          const characterBusy =
            bibleStudio?.busyTarget === `owner:${char.id}` ||
            bibleStudio?.busyTarget === char.id ||
            bibleStudio?.busyTarget === `portrait:${char.id}` ||
            bibleStudio?.busyTarget === `complete:${char.id}` ||
            Boolean(bibleStudio?.busyTarget?.startsWith('all:'));
          return (
          <div key={char.id} className="char-card">
            <BibleCharacterSlotGrid controller={bibleStudio} character={char} />
            <div className="char-actions" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {showLegacyPortrait && (
                <>
                  <div className="portrait-box">
                    {char.referenceImagePath ? (
                      <img
                        src={window.cineforge.toMediaUrl(project.id, char.referenceImagePath)}
                        alt={char.name}
                        title="点击查看大图"
                        role="button"
                        tabIndex={0}
                        style={{ cursor: 'zoom-in' }}
                        onClick={() =>
                          setImagePreview({
                            src: window.cineforge.toMediaUrl(project.id, char.referenceImagePath!),
                            title: `${char.name} · 定妆参考`,
                            filePath: char.referenceImagePath,
                            projectId: project.id,
                          })
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setImagePreview({
                              src: window.cineforge.toMediaUrl(project.id, char.referenceImagePath!),
                              title: `${char.name} · 定妆参考`,
                              filePath: char.referenceImagePath,
                              projectId: project.id,
                            });
                          }
                        }}
                      />
                    ) : (
                      <div style={{ textAlign: 'center', padding: 10, color: 'var(--text-muted)' }}>
                        <Sparkles size={22} color="#e5a93c" style={{ marginBottom: 6 }} />
                        <div style={{ fontSize: 11 }}>尚未生成定妆照</div>
                      </div>
                    )}
                  </div>
                  {qwenPortrait && char.referenceImagePath && !referenceMatchesQwenPortrait && (
                    <div style={{ fontSize: 10.5, lineHeight: 1.35, color: '#d8b45a' }}>
                      当前镜头参考为手动导入或其他生成结果；标准肖像仍在下方设定槽位管理。
                    </div>
                  )}
                </>
              )}
              {usesProfessionalBibleStudio && bibleStudio && (
                <>
                  <div className="char-action-pair">
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    disabled={Boolean(bibleStudio.busyTarget)}
                    title={
                      !portraitExists
                        ? '先生成一张定妆照用于快速确认角色；三视图、表情和服化不会同时生成'
                        : missingSheetCount > 0
                          ? '补全三视图、表情页和服化页；已有图片自动跳过'
                          : '按当前剧集风格和固定 seed 重绘本角色全套设定；旧图会自动备份'
                    }
                    onClick={() => {
                      if (!portraitExists) {
                        return bibleStudio.runGeneration({
                          target: 'portraits',
                          characterId: char.id,
                          busyKey: `owner:${char.id}`,
                        });
                      }
                      if (missingSheetCount > 0) {
                        return bibleStudio.runGeneration({
                          target: 'sheets',
                          characterId: char.id,
                          busyKey: `owner:${char.id}`,
                        });
                      }
                      return bibleStudio.runGeneration({
                        target: 'characters',
                        characterId: char.id,
                        force: true,
                        busyKey: `owner:${char.id}`,
                        confirmText: `将按当前剧集风格重绘「${char.name}」的全套设定，旧图会先备份。确定继续？`,
                      });
                    }}
                  >
                    <Wand2 size={12} />
                    {characterBusy && bibleStudio.busyTarget !== `complete:${char.id}`
                      ? '生成中...'
                      : !portraitExists
                        ? 'AI 快速生成定妆照'
                        : missingSheetCount > 0
                          ? `AI 补全角色设定（缺 ${missingSheetCount} 项）`
                          : 'AI 重绘角色全套'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={Boolean(bibleStudio.busyTarget) || !char.referenceImagePath}
                    title={
                      char.referenceImagePath
                        ? '以当前导入或生成的定妆照作为身份参考，补齐标准肖像、三视图、表情页和服化页；已有设定默认跳过，旧标准肖像会先备份。'
                        : '请先导入或生成一张定妆照'
                    }
                    onClick={() =>
                      void bibleStudio.runGeneration({
                        target: 'characters',
                        characterId: char.id,
                        syncReferencePortrait: true,
                        busyKey: `complete:${char.id}`,
                        confirmText: `将以「${char.name}」当前定妆照为准补齐全套视觉设定。已有三视图、表情和服化不会强制重绘；若标准肖像与当前定妆照不同，会先备份再同步。确定继续？`,
                      })
                    }
                  >
                    <Images size={12} />
                    {bibleStudio.busyTarget === `complete:${char.id}`
                      ? '正在补全…'
                      : '补全所有'}
                  </button>
                  </div>
                  {portraitExists && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={Boolean(bibleStudio.busyTarget)}
                      title="只重新生成当前角色的定妆肖像，不触发三视图、表情和服化"
                      onClick={() =>
                        void bibleStudio.runGeneration({
                          target: 'portraits',
                          characterId: char.id,
                          force: true,
                          varySeed: true,
                          busyKey: `portrait:${char.id}`,
                          confirmText: `将使用新的变体种子单独重绘「${char.name}」的定妆照，旧肖像会先备份。确定继续？`,
                        })
                      }
                    >
                      <Wand2 size={12} /> 单独重绘定妆
                    </button>
                  )}
                  {characterBusy && bibleStudio.activeTaskId && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      disabled={bibleStudio.cancelling}
                      onClick={() => void bibleStudio.cancelGeneration()}
                      title="中止当前 Qwen 生成；已经完成的图片会保留"
                    >
                      <Square size={11} />
                      {bibleStudio.cancelling ? '正在停止…' : '取消生成'}
                    </button>
                  )}
                </>
              )}
              {!usesProfessionalBibleStudio && !bibleItems.length && (
                <button
                  type="button"
                  className="btn btn-sm btn-amber"
                  disabled={Boolean(busyId)}
                  onClick={async () => {
                    setBusyId(char.id);
                    try {
                      await onGenerateCharSheet(char.id, 'auto');
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Wand2 size={12} />
                  {busyId === char.id
                    ? '生成中...'
                    : hasAiImageEngine
                      ? 'AI 生成定妆照'
                      : '生成定妆概念卡'}
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => handleImportCharImage(char.id)}
              >
                <Upload size={12} /> 导入本地定妆图
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                title="导入该角色的全身服装/三视图参考，双人镜头重拍关键帧时自动锁定防串色"
                onClick={async () => {
                  const abs = await window.cineforge.pickFile({
                    title: `选择「${char.name}」全身服化/三视图`,
                    filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                  });
                  if (!abs) return;
                  const rel = await window.cineforge.importMediaAsset(
                    project.id,
                    'characters',
                    abs,
                    `${char.id}_costume`,
                  );
                  await updateChar(char.id, (c) => {
                    const prev = c.bibleAssets ?? [];
                    const rest = prev.filter((a) => a.kind !== 'costume_detail');
                    return {
                      ...c,
                      bibleAssets: [
                        ...rest,
                        {
                          id: `${c.id}-costume`,
                          kind: 'costume_detail',
                          label: `${c.name} · 全身服化设定`,
                          path: rel,
                          updatedAt: new Date().toISOString(),
                        },
                      ],
                    };
                  });
                }}
              >
                <Images size={12} /> 导入全身/服化图
              </button>
              {(char.bibleAssets?.length ?? 0) > 0 && (
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', marginTop: 4, width: '100%' }}>
                  {(char.bibleAssets ?? []).map((asset) => {
                    const isPrimary =
                      Boolean(char.referenceImagePath) &&
                      char.referenceImagePath!.replace(/\\/g, '/') === asset.path.replace(/\\/g, '/');
                    return (
                      <div
                        key={asset.id}
                        style={{
                          position: 'relative',
                          width: 54,
                          display: 'grid',
                          gap: 2,
                        }}
                      >
                        <img
                          src={window.cineforge.toMediaUrl(project.id, asset.path)}
                          alt={asset.label}
                          title={`${asset.label}（点击查看大图）`}
                          style={{
                            width: 54,
                            height: 68,
                            borderRadius: 5,
                            objectFit: 'cover',
                            cursor: 'zoom-in',
                            border: isPrimary
                              ? '1.5px solid #e5a93c'
                              : '1px solid var(--border-subtle)',
                          }}
                          onClick={() =>
                            setImagePreview({
                              src: window.cineforge.toMediaUrl(project.id, asset.path),
                              title: asset.label,
                              filePath: asset.path,
                              projectId: project.id,
                            })
                          }
                        />
                        <span
                          style={{
                            fontSize: 9.5,
                            color: 'var(--text-muted)',
                            textAlign: 'center',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={asset.label}
                        >
                          {asset.kind === 'costume_detail'
                            ? '服化'
                            : asset.kind === 'turnaround'
                              ? '三视'
                              : asset.kind === 'portrait'
                                ? '肖像'
                                : asset.label}
                        </span>
                        {!isPrimary && (
                          <button
                            type="button"
                            title="移除该设定图"
                            style={{
                              position: 'absolute',
                              top: 2,
                              right: 2,
                              width: 15,
                              height: 15,
                              borderRadius: '50%',
                              border: 'none',
                              background: 'rgba(11,12,16,0.85)',
                              color: '#fca5a5',
                              cursor: 'pointer',
                              fontSize: 10,
                              lineHeight: '14px',
                              padding: 0,
                            }}
                            onClick={() =>
                              updateChar(char.id, (c) => ({
                                ...c,
                                bibleAssets: (c.bibleAssets ?? []).filter((a) => a.id !== asset.id),
                              }))
                            }
                          >
                            ×
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
              {char.referenceImagePath && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ color: 'var(--text-muted)' }}
                  title="清除当前定妆图并重置随机种子"
                  onClick={() =>
                    updateChar(char.id, (c) => ({
                      ...c,
                      referenceImagePath: undefined,
                      locked: false,
                      seed: 100000 + Math.floor(Math.random() * 890000),
                    }))
                  }
                >
                  清除定妆图
                </button>
              )}
              {usesProfessionalBibleStudio && bibleStudio && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={Boolean(bibleStudio.busyTarget) || !char.referenceImagePath}
                  title={
                    char.referenceImagePath
                      ? '以当前定妆照为唯一身份与妆造参考，扩图生成标准竖版肖像分辨率和圣经图像规范；旧肖像会自动备份。'
                      : '请先导入或生成一张定妆照'
                  }
                  onClick={() =>
                    void bibleStudio.runGeneration({
                      target: 'portraits',
                      characterId: char.id,
                      generatePortraitFromReference: true,
                      varySeed: true,
                      busyKey: `sync-portrait:${char.id}`,
                    })
                  }
                >
                  <Maximize2 size={12} />
                  {bibleStudio.busyTarget === `sync-portrait:${char.id}`
                    ? '正在同步肖像…'
                    : '同步到肖像'}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ fontWeight: 700, flex: 1, minWidth: 110 }}
                  value={char.name}
                  onChange={(e) => updateChar(char.id, (c) => ({ ...c, name: e.target.value }))}
                />
                {(['male', 'female'] as const).map((g) => {
                  const activeGender = inferCharacterGender(char) === g;
                  return (
                    <button
                      key={g}
                      type="button"
                      className={`btn btn-sm ${activeGender ? 'btn-amber' : 'btn-ghost'}`}
                      style={{ padding: '4px 8px' }}
                      title="锁定角色性别，自动同步外貌锚点与标准普通话声纹"
                      onClick={() =>
                        updateChar(char.id, (c) =>
                          applyProfileSwitch(c, g, inferCharacterAgeGroup(c)),
                        )
                      }
                    >
                      {g === 'male' ? '男' : '女'}
                    </button>
                  );
                })}
                <select
                  className="select"
                  style={{ width: 138, padding: '4px 6px', fontSize: 11.5 }}
                  title="选择角色年龄段（儿童/少年/青年/中年/老年），自动匹配对应年龄声纹与长相特征"
                  value={inferCharacterAgeGroup(char)}
                  onChange={(e) => {
                    const nextAge = e.target.value as CharacterAgeGroup;
                    updateChar(char.id, (c) =>
                      applyProfileSwitch(c, inferCharacterGender(c), nextAge),
                    );
                  }}
                >
                  {(Object.keys(CHARACTER_AGE_GROUPS) as CharacterAgeGroup[]).map((ag) => (
                    <option key={ag} value={ag}>
                      {CHARACTER_AGE_GROUPS[ag].label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={`btn btn-sm ${char.locked ? 'btn-amber' : 'btn-ghost'}`}
                  title="锁定后分镜自动参考此定妆照锁脸；改性别/年龄段后点「AI 生成定妆照」会用新种子重画并自动更新"
                  onClick={() => updateChar(char.id, (c) => ({ ...c, locked: !c.locked }))}
                >
                  {char.locked ? <Lock size={12} /> : <Unlock size={12} />}
                  {char.locked ? '已锁定' : '未锁定'}
                </button>
                {project.characters.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    title="从全剧全局角色库删除该角色"
                    onClick={() => void handleDeleteCharacter(char)}
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>

              {/* Simplified Chinese One-Line Bio + AI Complete */}
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ flex: 1, fontSize: 12 }}
                  placeholder="一句话人设（如：8岁顽皮小道童 / 70岁白发冷面长老）"
                  value={char.bio}
                  onChange={(e) => updateChar(char.id, (c) => ({ ...c, bio: e.target.value }))}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={Boolean(busyId)}
                  title="根据上方角色名与一句话人设，由 AI 自动补全外貌、年龄、服装与试听台词"
                  onClick={async () => {
                    setBusyId(`ai_${char.id}`);
                    try {
                      await onGenerateCharacter({
                        existingCharacterId: char.id,
                        brief: `${char.name}：${char.bio}`,
                        gender: inferCharacterGender(char),
                        ageGroup: inferCharacterAgeGroup(char),
                        role: char.role,
                        generatePortrait: false,
                      });
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Wand2 size={11} /> {busyId === `ai_${char.id}` ? '补全中...' : 'AI 补全资料'}
                </button>
              </div>

              {/* Collapsible Advanced English Visual Anchors */}
              <div>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  style={{ padding: '2px 6px', fontSize: 11, color: 'var(--text-secondary)' }}
                  onClick={() =>
                    setExpandedCharIds((prev) => ({ ...prev, [char.id]: !prev[char.id] }))
                  }
                >
                  {expandedCharIds[char.id] ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  高级视觉锚点（AI 已自动生成，{expandedCharIds[char.id] ? '收起' : '展开可微调'}）
                </button>
                {expandedCharIds[char.id] && (
                  <div style={{ display: 'grid', gap: 6, marginTop: 6 }}>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <div>
                        <label className="field-label">年龄与体型锚点</label>
                        <input
                          className="input"
                          value={char.visualAnchors.ageAndBuild}
                          onChange={(e) =>
                            updateChar(char.id, (c) => ({
                              ...c,
                              visualAnchors: { ...c.visualAnchors, ageAndBuild: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="field-label">五官与发型（防漂移）</label>
                        <input
                          className="input"
                          value={char.visualAnchors.faceAndHair}
                          onChange={(e) =>
                            updateChar(char.id, (c) => ({
                              ...c,
                              visualAnchors: { ...c.visualAnchors, faceAndHair: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      <div>
                        <label className="field-label">固定服装</label>
                        <input
                          className="input"
                          value={char.visualAnchors.outfit}
                          onChange={(e) =>
                            updateChar(char.id, (c) => ({
                              ...c,
                              visualAnchors: { ...c.visualAnchors, outfit: e.target.value },
                            }))
                          }
                        />
                      </div>
                      <div>
                        <label className="field-label">标志性信物 / 配饰</label>
                        <input
                          className="input"
                          value={char.visualAnchors.signatureItem}
                          onChange={(e) =>
                            updateChar(char.id, (c) => ({
                              ...c,
                              visualAnchors: { ...c.visualAnchors, signatureItem: e.target.value },
                            }))
                          }
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Voice Casting Bar (16 Full-Age Standard Mandarin Voices + Editable/Auto Audition Line) */}
              <div
                className="card-inner"
                style={{ padding: 8, display: 'grid', gap: 6 }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <select
                    className="select"
                    style={{ width: 224, padding: '4px 6px' }}
                    value={resolveCharacterLockedVoice(char).speakerId}
                    onChange={(e) => {
                      const chosen = QWEN3_TTS_SPEAKERS.find((sp) => sp.id === e.target.value);
                      updateChar(char.id, (c) =>
                        applyProfileSwitch(
                          c,
                          chosen ? chosen.gender : inferCharacterGender(c),
                          chosen ? chosen.ageGroup : inferCharacterAgeGroup(c),
                          e.target.value,
                        ),
                      );
                    }}
                  >
                    <optgroup label="标准普通话 · 儿童童声 (6–12岁)">
                      {QWEN3_TTS_SPEAKERS.filter((sp) => sp.ageGroup === 'child').map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="标准普通话 · 少年 / 少女 (13–19岁)">
                      {QWEN3_TTS_SPEAKERS.filter((sp) => sp.ageGroup === 'teen').map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="标准普通话 · 青年男声">
                      {QWEN3_TTS_SPEAKERS.filter(
                        (sp) => sp.ageGroup === 'young' && sp.gender === 'male',
                      ).map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="标准普通话 · 青年女声">
                      {QWEN3_TTS_SPEAKERS.filter(
                        (sp) => sp.ageGroup === 'young' && sp.gender === 'female',
                      ).map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="标准普通话 · 中年实力派与旁白 (38–58岁)">
                      {QWEN3_TTS_SPEAKERS.filter((sp) => sp.ageGroup === 'middle').map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="标准普通话 · 老年长辈 (60岁+)">
                      {QWEN3_TTS_SPEAKERS.filter((sp) => sp.ageGroup === 'elder').map((sp) => (
                        <option key={sp.id} value={sp.id}>
                          {sp.label}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                  <select
                    className="select"
                    style={{ width: 96, padding: '4px 6px' }}
                    value={char.voice.defaultEmotion}
                    onChange={(e) =>
                      updateChar(char.id, (c) => ({
                        ...c,
                        voice: {
                          ...c.voice,
                          defaultEmotion: e.target.value as DialogueEmotion,
                        },
                      }))
                    }
                  >
                    {(Object.keys(EMOTION_PRESETS) as DialogueEmotion[]).map((em) => (
                      <option key={em} value={em}>
                        {EMOTION_PRESETS[em].label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    disabled={busyId === `voice_${char.id}`}
                    onClick={() => handlePreviewVoice(char)}
                  >
                    <Volume2 size={12} /> {busyId === `voice_${char.id}` ? '试听合成中...' : '试听声线'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    onClick={() => handleImportRefAudio(char.id)}
                    title="导入 3~10 秒人声采样（内置 Qwen3-TTS-Base 零样本声纹克隆锁角）"
                  >
                    {char.voice.refAudioPath ? '更换参考音' : '+ 克隆参考音'}
                  </button>
                  {char.voice.refAudioPath && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      title="清除自定义参考音频，恢复预设普通话声纹"
                      onClick={() =>
                        updateChar(char.id, (c) => ({
                          ...c,
                          voice: { ...c.voice, refAudioPath: undefined },
                        }))
                      }
                    >
                      恢复预设声纹
                    </button>
                  )}
                </div>

                {/* Editable + Auto-Generatable Audition Line */}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input
                    className="input"
                    style={{ flex: 1, padding: '4px 8px', fontSize: 11.5 }}
                    placeholder="试听台词：可直接修改，或点击右侧「换一句 / AI 生成」"
                    value={char.voice.previewText ?? buildDefaultVoicePreviewLine(char, project)}
                    onChange={(e) =>
                      updateChar(char.id, (c) => ({
                        ...c,
                        voice: { ...c.voice, previewText: e.target.value },
                      }))
                    }
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={Boolean(busyId)}
                    title="按角色性格、年龄与当前情绪自动生成新的试听台词"
                    onClick={async () => {
                      setBusyId(`line_${char.id}`);
                      try {
                        await onGenerateVoicePreviewLine(char.id);
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    <Sparkles size={11} /> {busyId === `line_${char.id}` ? '生成中...' : '自动生成台词'}
                  </button>
                </div>
              </div>
            </div>
          </div>
          );
        })}
      </div>

      {/* Independent Props Library */}
      {propCount > 0 && (
        <>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 10,
            }}
          >
            <strong style={{ fontSize: 14 }}>
              独立道具库（与角色分离 · {propCount}）
            </strong>
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              武器、令牌、法器单独定妆，避免污染角色三视图与关键帧身份参考
            </span>
          </div>

          <div className="bible-grid" style={{ marginBottom: 22 }}>
            {(project.props ?? []).map((prop) => {
              const liveItems = bibleStudio?.propItemsFor(prop) ?? [];
              const persistedAssets = prop.bibleAssets ?? [];
              return (
                <div key={prop.id} className="card" style={{ display: 'grid', gap: 10 }}>
                  <input
                    className="input"
                    style={{ fontWeight: 700 }}
                    value={prop.name}
                    onChange={(e) => updateProp(prop.id, (p) => ({ ...p, name: e.target.value }))}
                  />
                  <input
                    className="input"
                    value={prop.description ?? ''}
                    placeholder="道具描述、材质、尺寸感、发光特征与剧情作用"
                    onChange={(e) =>
                      updateProp(prop.id, (p) => ({ ...p, description: e.target.value }))
                    }
                  />
                  <BiblePropSlotGrid controller={bibleStudio} prop={prop} />
                  {liveItems.length === 0 && prop.referenceImagePath && (
                    <div
                      style={{
                        height: 150,
                        borderRadius: 8,
                        overflow: 'hidden',
                        border: '1px solid var(--border-subtle)',
                      }}
                    >
                      <img
                        src={window.cineforge.toMediaUrl(project.id, prop.referenceImagePath)}
                        alt={prop.name}
                        title="点击查看大图"
                        role="button"
                        tabIndex={0}
                        onClick={() =>
                          setImagePreview({
                            src: window.cineforge.toMediaUrl(project.id, prop.referenceImagePath!),
                            title: `${prop.name} · 道具参考`,
                            filePath: prop.referenceImagePath,
                            projectId: project.id,
                          })
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            setImagePreview({
                              src: window.cineforge.toMediaUrl(project.id, prop.referenceImagePath!),
                              title: `${prop.name} · 道具参考`,
                              filePath: prop.referenceImagePath,
                              projectId: project.id,
                            });
                          }
                        }}
                        style={{ width: '100%', height: '100%', objectFit: 'contain', background: '#08090d', cursor: 'zoom-in' }}
                      />
                    </div>
                  )}
                  {liveItems.length === 0 &&
                    !prop.referenceImagePath &&
                    persistedAssets.length > 0 && (
                      <div style={{ display: 'flex', gap: 8, overflowX: 'auto' }}>
                        {persistedAssets.map((asset) => (
                          <img
                            key={asset.id}
                            src={window.cineforge.toMediaUrl(project.id, asset.path)}
                            alt={asset.label}
                            title={`${asset.label}（点击查看大图）`}
                            role="button"
                            tabIndex={0}
                            onClick={() =>
                              setImagePreview({
                                src: window.cineforge.toMediaUrl(project.id, asset.path),
                                title: asset.label,
                                filePath: asset.path,
                                projectId: project.id,
                              })
                            }
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                setImagePreview({
                                  src: window.cineforge.toMediaUrl(project.id, asset.path),
                                  title: asset.label,
                                  filePath: asset.path,
                                  projectId: project.id,
                                });
                              }
                            }}
                            style={{
                              width: 132,
                              height: 150,
                              objectFit: 'contain',
                              background: '#08090d',
                              borderRadius: 8,
                              border: '1px solid var(--border-subtle)',
                              cursor: 'zoom-in',
                            }}
                          />
                        ))}
                      </div>
                    )}
                </div>
              );
            })}

            {bibleStudio?.unmatchedPropGroups.map((group) => (
              <div key={group.ownerId} className="card" style={{ display: 'grid', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                  <strong style={{ fontSize: 13 }}>{group.ownerName}</strong>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost btn-danger"
                    disabled={Boolean(bibleStudio.busyTarget)}
                    onClick={() =>
                      void bibleStudio.removeOwnerGroup({
                        category: 'props',
                        ownerId: group.ownerId,
                        ownerName: group.ownerName,
                        itemCount: group.items.length,
                      })
                    }
                  >
                    <Trash2 size={12} /> 清理未匹配道具
                  </button>
                </div>
                <BibleOwnerSlotGrid controller={bibleStudio} items={group.items} title="Qwen 独立道具槽位" />
              </div>
            ))}
          </div>
        </>
      )}

      {/* Locations Section */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 10,
        }}
      >
        <strong style={{ fontSize: 14 }}>全局场景母库（全剧共享 · {project.locations.length}）</strong>
        <button type="button" className="btn btn-sm" onClick={handleAddLoc}>
          <Plus size={13} /> 新增场景
        </button>
      </div>

      <div className="bible-grid">
        {project.locations.map((loc) => {
          const boundShotCount = project.shots.filter((s) => s.locationId === loc.id).length;
          const totalBoundCount = seasons.reduce(
            (acc, s) =>
              acc +
              s.episodes.reduce(
                (eAcc, ep) => eAcc + ep.shots.filter((sh) => sh.locationId === loc.id).length,
                0,
              ),
            0,
          );
          const isPinnedInEpisode = activeEpisode.locationIds.includes(loc.id);
          const qwenSceneItems = bibleStudio?.locationItems(loc) ?? [];
          const primaryScene =
            qwenSceneItems.find((item) => /empty|default|plate/i.test(item.id)) ??
            qwenSceneItems[0];
          const referenceMatchesQwenScene =
            Boolean(primaryScene) &&
            loc.referenceImagePath
              ?.replace(/\\/g, '/')
              .includes(primaryScene!.relPath.replace(/\\/g, '/'));
          const showLegacySceneImage = !primaryScene || !referenceMatchesQwenScene;
          const missingSceneItems = qwenSceneItems.filter((item) => !item.exists).length;
          const allSceneItemsExist = qwenSceneItems.length > 0 && missingSceneItems === 0;
          return (
            <div key={loc.id} className="card" style={{ display: 'grid', gap: 10 }}>
              <BibleLocationSlotGrid controller={bibleStudio} location={loc} />
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                <input
                  className="input"
                  style={{ fontWeight: 700, flex: 1, minWidth: 140 }}
                  placeholder="输入中文场景名（直接用于 AI 生图）"
                  value={loc.name}
                  onChange={(e) => updateLoc(loc.id, (l) => ({ ...l, name: e.target.value }))}
                />
                <span className="pill-badge pill-amber" style={{ fontSize: 10.5 }}>
                  本集 {boundShotCount} 镜 / 全剧 {totalBoundCount} 镜
                </span>
                <button
                  type="button"
                  className={`btn btn-sm ${isPinnedInEpisode ? 'btn-amber' : 'btn-ghost'}`}
                  title="固定到当前集的快捷场景列表中，在导演分镜台可一键选用"
                  onClick={() => onUpdateProject(toggleEpisodeLocation(project, loc.id))}
                >
                  {isPinnedInEpisode ? '✓ 已在本集场景列表' : '+ 加入本集场景列表'}
                </button>
                {usesProfessionalBibleStudio && bibleStudio && (
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    disabled={Boolean(bibleStudio.busyTarget)}
                    onClick={() =>
                      void bibleStudio.runGeneration({
                        target: 'scenes',
                        locationId: loc.id,
                        force: allSceneItemsExist,
                        busyKey: `owner:${loc.id}`,
                        confirmText: allSceneItemsExist
                          ? `将按当前剧集风格重绘场景「${loc.name}」，旧图会先备份。确定继续？`
                          : undefined,
                      })
                    }
                  >
                    <Wand2 size={12} />
                    {bibleStudio.busyTarget === `owner:${loc.id}`
                      ? '生成中...'
                      : qwenSceneItems.length === 0
                        ? 'AI 生成场景设定'
                        : missingSceneItems
                          ? `AI 补全场景（缺 ${missingSceneItems}）`
                          : 'AI 重绘场景'}
                  </button>
                )}
                {!usesProfessionalBibleStudio && !qwenSceneItems.length && (
                  <button
                    type="button"
                    className="btn btn-sm btn-amber"
                    disabled={Boolean(busyId)}
                    onClick={async () => {
                      setBusyId(loc.id);
                      try {
                        await onGenerateLocSheet(loc.id, 'auto');
                      } finally {
                        setBusyId(null);
                      }
                    }}
                  >
                    <Wand2 size={12} />{' '}
                    {busyId === loc.id
                      ? '生成中...'
                      : hasAiImageEngine
                        ? 'AI 生成场景照'
                        : '生成场景概念图'}
                  </button>
                )}
                <button
                  type="button"
                  className={`btn btn-sm ${loc.locked ? 'btn-amber' : 'btn-ghost'}`}
                  title="锁定场景后，绑定该场景的分镜在 AI 生图时会自动参照此场景母图"
                  onClick={() => updateLoc(loc.id, (l) => ({ ...l, locked: !l.locked }))}
                >
                  {loc.locked ? <Lock size={12} /> : <Unlock size={12} />}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  title="删除该场景（已绑定分镜将自动解绑或切换到下一场景）"
                  onClick={() => handleDeleteLoc(loc.id)}
                >
                  <Trash2 size={12} />
                </button>
              </div>
              {showLegacySceneImage && loc.referenceImagePath && (
                <>
                  <div
                    style={{
                      height: 120,
                      borderRadius: 8,
                      overflow: 'hidden',
                      border: '1px solid var(--border-subtle)',
                    }}
                  >
                    <img
                      src={window.cineforge.toMediaUrl(project.id, loc.referenceImagePath)}
                      alt={loc.name}
                      title="点击查看大图"
                      role="button"
                      tabIndex={0}
                      onClick={() =>
                        setImagePreview({
                          src: window.cineforge.toMediaUrl(project.id, loc.referenceImagePath!),
                          title: `${loc.name} · 场景参考`,
                          filePath: loc.referenceImagePath,
                          projectId: project.id,
                        })
                      }
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          setImagePreview({
                            src: window.cineforge.toMediaUrl(project.id, loc.referenceImagePath!),
                            title: `${loc.name} · 场景参考`,
                            filePath: loc.referenceImagePath,
                            projectId: project.id,
                          });
                        }
                      }}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'zoom-in' }}
                    />
                  </div>
                  {primaryScene && !referenceMatchesQwenScene && (
                    <div style={{ fontSize: 10.5, lineHeight: 1.35, color: '#d8b45a' }}>
                      当前镜头参考为手动导入或其他生成结果；场景状态图在下方设定槽位管理。
                    </div>
                  )}
                </>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => handleImportLocImage(loc.id)}
                >
                  <Upload size={12} /> 导入本地场景图
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  title="为该场景添加东/西/南/北等不同机位方向的实景母板，可在导演分镜台按镜头绑定"
                  onClick={async () => {
                    const abs = await window.cineforge.pickFile({
                      title: `为「${loc.name}」导入机位实景母板`,
                      filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
                    });
                    if (!abs) return;
                    const rel = await window.cineforge.importMediaAsset(
                      project.id,
                      'locations',
                      abs,
                      `${loc.id}_angle`,
                    );
                    await updateLoc(loc.id, (l) => {
                      const prev = l.bibleAssets ?? [];
                      const nextNum = prev.length + 1;
                      return {
                        ...l,
                        referenceImagePath: l.referenceImagePath || rel,
                        locked: true,
                        bibleAssets: [
                          ...prev,
                          {
                            id: `${l.id}-angle-${Date.now().toString(36)}`,
                            kind: 'scene_state',
                            label: `${l.name} · 机位板 ${nextNum}`,
                            path: rel,
                            updatedAt: new Date().toISOString(),
                          },
                        ],
                      };
                    });
                  }}
                >
                  <Images size={12} /> + 导入机位实景板
                </button>
                {project.shots.length > 0 && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    title="把当前集所有分镜的场景统一设为当前场景，也可到分镜台单镜调整"
                    onClick={() => handleApplyLocToAllShots(loc.id)}
                  >
                    应用到本集全部镜头（{project.shots.length}）
                  </button>
                )}
              </div>
              {(loc.bibleAssets?.length ?? 0) > 0 && (
                <div className="card-inner" style={{ display: 'grid', gap: 7, padding: 9 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="field-label" style={{ margin: 0, fontSize: 11, color: '#f2bc57' }}>
                      多机位实景母板库（{loc.bibleAssets!.length} 张）
                    </span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                      可在导演分镜台为每个镜头单独指定朝向板
                    </span>
                  </div>
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
                      gap: 8,
                    }}
                  >
                    {loc.bibleAssets!.map((asset) => {
                      const isPrimary =
                        Boolean(loc.referenceImagePath) &&
                        loc.referenceImagePath!.replace(/\\/g, '/') === asset.path.replace(/\\/g, '/');
                      return (
                        <div
                          key={asset.id}
                          style={{
                            display: 'grid',
                            gap: 4,
                            padding: 5,
                            borderRadius: 7,
                            border: isPrimary
                              ? '1px solid rgba(229,169,60,0.6)'
                              : '1px solid var(--border-subtle)',
                            background: 'rgba(255,255,255,0.025)',
                          }}
                        >
                          <img
                            src={window.cineforge.toMediaUrl(project.id, asset.path)}
                            alt={asset.label}
                            title="点击放大查看实景板"
                            style={{
                              width: '100%',
                              aspectRatio: '16 / 9',
                              objectFit: 'cover',
                              borderRadius: 4,
                              cursor: 'zoom-in',
                            }}
                            onClick={() =>
                              setImagePreview({
                                src: window.cineforge.toMediaUrl(project.id, asset.path),
                                title: asset.label,
                                filePath: asset.path,
                                projectId: project.id,
                              })
                            }
                          />
                          <input
                            className="input"
                            style={{ padding: '2px 5px', fontSize: 10.5 }}
                            value={asset.label}
                            onChange={(e) =>
                              updateLoc(loc.id, (l) => ({
                                ...l,
                                bibleAssets: (l.bibleAssets ?? []).map((a) =>
                                  a.id === asset.id ? { ...a, label: e.target.value } : a,
                                ),
                              }))
                            }
                          />
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4 }}>
                            {isPrimary ? (
                              <span className="pill-badge pill-amber" style={{ fontSize: 9.5, padding: '1px 5px' }}>
                                当前主图
                              </span>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost"
                                style={{ padding: '1px 6px', fontSize: 10 }}
                                onClick={() =>
                                  updateLoc(loc.id, (l) => ({
                                    ...l,
                                    referenceImagePath: asset.path,
                                    locked: true,
                                  }))
                                }
                              >
                                设为主图
                              </button>
                            )}
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost"
                              style={{ padding: '1px 5px', fontSize: 10, color: '#fca5a5' }}
                              onClick={() =>
                                updateLoc(loc.id, (l) => ({
                                  ...l,
                                  bibleAssets: (l.bibleAssets ?? []).filter((a) => a.id !== asset.id),
                                }))
                              }
                            >
                              删除
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <div>
                  <label className="field-label">时段与光源</label>
                  <input
                    className="input"
                    value={loc.timeOfDay}
                    placeholder="如：暴雨夜 · 霓虹逆光 / 清晨薄雾"
                    onChange={(e) => updateLoc(loc.id, (l) => ({ ...l, timeOfDay: e.target.value }))}
                  />
                </div>
                <div>
                  <label className="field-label">场景细节与氛围（直接驱动生图）</label>
                  <input
                    className="input"
                    value={loc.atmosphere}
                    placeholder="如：青瓦白墙、垂柳乌篷船、积水反光"
                    onChange={(e) => updateLoc(loc.id, (l) => ({ ...l, atmosphere: e.target.value }))}
                  />
                </div>
              </div>
              <div>
                <label className="field-label">英文补充提示词（可选，留空即直接按上方中文场景生成）</label>
                <textarea
                  className="textarea"
                  rows={2}
                  placeholder="可选英文细节描述；修改上方中文场景名/氛围后可直接点「AI 生成场景照」"
                  value={loc.visualPromptEn}
                  onChange={(e) => updateLoc(loc.id, (l) => ({ ...l, visualPromptEn: e.target.value }))}
                />
              </div>
            </div>
          );
        })}
      </div>
      <ImageLightbox image={imagePreview} onClose={() => setImagePreview(null)} />
    </div>
  );
}
