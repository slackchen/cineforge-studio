import { getActiveHierarchy } from './projectHierarchy';
import { GENRE_TEMPLATES, VISUAL_STYLE_PRESETS } from './presets';
import type { DramaProject } from './types';

export interface PipelineStyleSource {
  title?: string;
  style?: string;
  palette?: string;
  genre?: string;
  logline?: string;
  synopsis?: string;
}

export interface DramaStyleProfile {
  genre: DramaProject['genre'];
  genreName: string;
  visualStyle: DramaProject['visualStyle'];
  styleName: string;
  stylePromptEn: string;
  title: string;
  logline: string;
  storySummary: string;
  episodeTitle?: string;
  episodeSynopsis?: string;
  palette?: string;
  pipelineStyle?: string;
  aspectRatio: DramaProject['aspectRatio'];
  isXianxia: boolean;
  imageDirectiveZh: string;
  characterDirectiveZh: string;
  negativeZh: string;
  llmBriefZh: string;
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

export function buildDramaStyleProfile(
  project: DramaProject,
  external?: PipelineStyleSource | null,
): DramaStyleProfile {
  const { episode } = getActiveHierarchy(project);
  const genreName =
    GENRE_TEMPLATES.find((item) => item.id === project.genre)?.name ?? project.genre;
  const visual =
    VISUAL_STYLE_PRESETS[project.visualStyle] ?? VISUAL_STYLE_PRESETS.cinematic_realism;
  const title = cleanText(external?.title) || project.title;
  const logline =
    cleanText(external?.logline) || cleanText(project.logline) || cleanText(project.scriptSummary);
  const episodeTitle = cleanText(episode?.title) || undefined;
  const episodeSynopsis =
    cleanText(episode?.scriptSummary) || cleanText(episode?.hookSummary) || undefined;
  const palette = cleanText(external?.palette) || undefined;
  const pipelineStyle = cleanText(external?.style) || undefined;
  const storySummary = [logline, episodeTitle ? `当前集：${episodeTitle}` : '', episodeSynopsis]
    .filter(Boolean)
    .join('；');

  const isXianxia =
    project.genre === 'xianxia' ||
    /仙侠|修仙|古风|宗门|剑修|玄幻|洪荒/.test(
      `${title} ${logline} ${storySummary} ${pipelineStyle ?? ''}`,
    );

  const paletteLine = palette
    ? `统一色彩与光影：${palette}。`
    : isXianxia
      ? '统一为写实电影级东方仙侠质感，青墨冷调、克制的金青灵力高光、真实体积光与空气透视，避免高饱和网游配色。'
      : '';

  const imageDirectiveZh = [
    `作品《${title}》。本剧为「${genreName}」，视觉风格为「${visual.name}」：${visual.promptPrefixEn}`,
    paletteLine,
    storySummary ? `剧情基调与叙事语境：${storySummary}。` : '',
    '所有角色、服装、道具和场景必须服务于同一部剧集的时代、题材、色彩和镜头质感，不能生成与剧情无关的现代元素、卡通游戏感或另一部剧的造型。',
  ]
    .filter(Boolean)
    .join('');

  const characterDirectiveZh = isXianxia
    ? '角色必须是可信的中国古风仙侠人物，骨相、发型、服饰层级、面料磨损和身份气质符合宗门/修仙世界观；定妆照以人物身份和服装为主，不把独立武器、法器、道具塞进肖像或三视图手中，避免道具污染角色一致性。'
    : '角色妆造、服装、年龄感和标志物必须符合当前题材、时代与剧情身份，避免跨题材混搭。';

  const negativeZh = isXianxia
    ? '现代服饰，现代建筑，西式面孔，卡通，动漫，插画，3D塑料感，游戏低模，网红脸，过度磨皮，与剧情无关的武器或法器，文字，水印，logo'
    : '与本剧题材不符的服饰、建筑和道具，卡通感，低质CG，塑料皮肤，过度磨皮，文字，水印，logo';

  const llmBriefZh = [
    `剧名：${title}`,
    `题材：${genreName}`,
    `视觉风格：${visual.name}（${visual.promptPrefixEn}）`,
    palette ? `色彩光影：${palette}` : '',
    storySummary ? `剧情：${storySummary}` : '',
    isXianxia
      ? '角色视觉描述必须落到中国古风仙侠世界观：真实年龄、中式骨相与发型、符合身份的宗门服饰、面料、妆造和克制标志物；不要现代服装、西式审美或网游夸张装备。'
      : '角色视觉描述必须与上述题材、时代、色彩和剧集质感一致。',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    genre: project.genre,
    genreName,
    visualStyle: project.visualStyle,
    styleName: visual.name,
    stylePromptEn: visual.promptPrefixEn,
    title,
    logline,
    storySummary,
    episodeTitle,
    episodeSynopsis,
    palette,
    pipelineStyle,
    aspectRatio: project.aspectRatio,
    isXianxia,
    imageDirectiveZh,
    characterDirectiveZh,
    negativeZh,
    llmBriefZh,
  };
}
