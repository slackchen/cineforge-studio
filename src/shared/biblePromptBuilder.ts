import { CHARACTER_AGE_GROUPS } from './presets';
import type { CharacterAsset, LocationAsset } from './types';
import type { DramaStyleProfile } from './dramaStyleProfile';

export interface BiblePromptItem {
  id: string;
  kind:
    | 'portrait'
    | 'turnaround'
    | 'expression_sheet'
    | 'costume_detail'
    | 'scene_state';
  width: number;
  height: number;
  dependsOn?: string;
  useIdentityReference?: boolean;
  prompt: string;
}

const ROLE_LABELS: Record<CharacterAsset['role'], string> = {
  protagonist: '核心主角',
  antagonist: '主要对手/反派',
  supporting: '重要配角',
  narrator: '旁白叙事角色',
};

export function safeBibleOwnerId(value: string): string {
  const ascii = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  if (ascii) return ascii;
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  return `owner-${hash.toString(36)}`;
}

export function buildCharacterIdentity(
  character: CharacterAsset,
  style?: DramaStyleProfile,
): string {
  const ageLabel = character.ageGroup
    ? CHARACTER_AGE_GROUPS[character.ageGroup].label
    : '年龄气质与角色设定一致';
  const genderLabel =
    character.gender === 'female' ? '中国女性' : character.gender === 'male' ? '中国男性' : '中国人物';
  const anchors = character.visualAnchors;
  const anchorLines = [
    anchors?.ageAndBuild ? `身形年龄：${anchors.ageAndBuild}` : '',
    anchors?.faceAndHair ? `五官发型：${anchors.faceAndHair}` : '',
    anchors?.outfit ? `服装材质：${anchors.outfit}` : '',
    anchors?.signatureItem ? `可穿戴身份细节：${anchors.signatureItem}` : '',
  ].filter(Boolean);

  return [
    `${ageLabel}${genderLabel}，剧中定位：${ROLE_LABELS[character.role] ?? '重要角色'}。`,
    character.bio ? `人物设定：${character.bio}` : '',
    ...anchorLines,
    style?.isXianxia
      ? '整体必须符合写实中国古风仙侠世界观，避免现代妆造、网红脸、西式礼服和网游塑料装备。'
      : '',
    '若文字中出现剑、法器、手持物，本角色肖像与三视图均不手持；武器和法器由独立道具设定页负责。',
  ]
    .filter(Boolean)
    .join('');
}

function withStyle(
  style: DramaStyleProfile | undefined,
  prompt: string,
  options: { includeCharacterDirective?: boolean } = {},
): string {
  if (!style) return prompt;
  const { includeCharacterDirective = true } = options;
  return `${style.imageDirectiveZh}${includeCharacterDirective ? style.characterDirectiveZh : ''}${prompt}`;
}

export function buildSceneBibleItem(
  location: LocationAsset,
  style?: DramaStyleProfile,
): BiblePromptItem {
  const ownerId = safeBibleOwnerId(location.id);
  const details = [
    location.timeOfDay ? `时间：${location.timeOfDay}` : '',
    location.atmosphere ? `氛围：${location.atmosphere}` : '',
    location.visualPromptEn ? `Visual design: ${location.visualPromptEn}` : '',
  ]
    .filter(Boolean)
    .join('。');
  return {
    id: `${ownerId}-state`,
    kind: 'scene_state',
    width: 896,
    height: 1536,
    prompt: `${style?.imageDirectiveZh ?? ''}专业影视场景状态设定图，竖屏构图，场景「${location.name}」。${details}。空间结构、材质、光线方向、色彩和关键陈设清晰可信，具备可用于后续镜头生成的统一空间锚点；本图为纯场景空镜，不出现任何人物、人脸、人影、角色或动物，不出现文字、水印、现代穿帮元素。`,
  };
}

export function buildCharacterBibleItems(
  character: CharacterAsset,
  style?: DramaStyleProfile,
): BiblePromptItem[] {
  const ownerId = safeBibleOwnerId(character.id);
  const name = character.name || ownerId;
  const identity = buildCharacterIdentity(character, style);
  const portraitId = `${ownerId}-portrait`;

  return [
    {
      id: portraitId,
      kind: 'portrait',
      width: 896,
      height: 1152,
      prompt: withStyle(
        style,
        `超写实电影级角色定妆半身肖像，中性青灰摄影棚背景，柔和侧逆光与符合本剧色调的微弱轮廓光。人物：${identity}。表情和姿态符合角色身份与当前剧集基调，皮肤毛孔、发丝、布料纤维、磨损和饰品细节真实，85mm人像镜头，浅景深，电影胶片颗粒。画面中只有${name}一人，双手自然空置，不持武器、法器或任何独立道具，不出现文字、水印或边框。`,
      ),
    },
    {
      id: `${ownerId}-turnaround`,
      kind: 'turnaround',
      width: 1600,
      height: 928,
      dependsOn: portraitId,
      prompt: withStyle(
        style,
        `专业影视角色三视图设定页，纯中性灰背景，均匀棚拍光。同一人物${name}的正面、严格侧面、背面三个全身视图横向等距排列，身高比例、五官、发型、服装层级、配色、磨损和鞋履完全一致，脚底对齐，姿态中立，双臂自然下垂，双手空置，不持武器或法器。服装结构、腰带、衣摆、刺绣、材质和靴履在三个角度清楚可辨；无文字标注、箭头、水印。`,
      ),
    },
    {
      id: `${ownerId}-expressions`,
      kind: 'expression_sheet',
      width: 1600,
      height: 928,
      dependsOn: portraitId,
      prompt: withStyle(
        style,
        `专业演员表情设定页，2×2四格，统一背景、发型、妆造和服装。围绕${name}的身份与剧情冲突呈现四种可信表情：克制、坚定、情绪爆发、关键转折时的震惊或觉醒；四格五官结构一致，仅表情、眼神和轻微面部状态变化，不持武器，无文字标签、箭头或水印。`,
      ),
    },
    {
      id: `${ownerId}-costume`,
      kind: 'costume_detail',
      width: 1600,
      height: 928,
      dependsOn: portraitId,
      useIdentityReference: false,
      prompt: withStyle(
        style,
        [
          `90度正上方垂直俯拍的专业影视服装静物设定板（wardrobe flat lay / costume design board），中性灰桌面，柔和均匀棚拍光。`,
          character.visualAnchors?.outfit
            ? `服装材质、配色与层级：${character.visualAnchors.outfit}。`
            : '',
          character.visualAnchors?.signatureItem
            ? `可穿戴身份细节：${character.visualAnchors.signatureItem}。`
            : '',
          `符合${name}身份的长袍、裙衫、面料样片、腰带、刺绣、发饰、玉佩、鞋履和磨损细节按服装板整齐平铺陈列；所有服饰均折叠或平整铺在桌面上，与桌面贴合。画面只包含纺织品、鞋履和可穿戴首饰，材质、配色和纹样与本剧统一，无文字说明、无水印。`,
        ]
          .filter(Boolean)
          .join(''),
        { includeCharacterDirective: false },
      ),
    },
  ];
}
