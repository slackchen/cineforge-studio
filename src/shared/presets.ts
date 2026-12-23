import { getShotDialogueLines } from './dialogueSanitizer';
import type {
  BeatTag,
  CameraAngle,
  CameraMove,
  CharacterAgeGroup,
  CharacterAsset,
  CharacterGender,
  ColorGradePreset,
  DialogueEmotion,
  DramaGenre,
  DramaProject,
  LocationAsset,
  PacingCheckItem,
  PacingReport,
  ShotDialogueLine,
  ShotItem,
  ShotSize,
  SubtitleStyle,
  TransitionType,
  VisualStyle,
} from './types';

export interface GenreTemplate {
  id: DramaGenre;
  name: string;
  badge: string;
  recommendedAspect: '9:16' | '16:9';
  recommendedStyle: VisualStyle;
  description: string;
  sampleTitle: string;
  sampleIdea: string;
  sampleLogline: string;
  buildBlueprint: (title: string, idea: string, targetDurationSec: number) => {
    scriptSummary: string;
    characters: CharacterAsset[];
    locations: LocationAsset[];
    shots: ShotItem[];
  };
}

export const VISUAL_STYLE_PRESETS: Record<
  VisualStyle,
  {
    name: string;
    tag: string;
    description: string;
    promptPrefixEn: string;
    negativePromptEn: string;
    accentColor: string;
  }
> = {
  cinematic_realism: {
    name: '院线写实短剧',
    tag: '真人大片感',
    description: '高对比电影布光、35mm胶片质感、浅景深肤质真实',
    promptPrefixEn:
      'cinematic film still, shot on ARRI Alexa Mini LF, 35mm anamorphic lens, dramatic chiaroscuro rim lighting, shallow depth of field, ultra realistic skin texture, rich film color grading, 8k uhd',
    negativePromptEn:
      'anime, cartoon, 3d render, plastic skin, blurry, deformed hands, extra fingers, distorted face, watermark, text overlay',
    accentColor: '#E5A93C',
  },
  donghua_3d: {
    name: '国漫3D高燃CG',
    tag: '爆款漫剧首选',
    description: '玄幻/都市高燃3D CG质感，精雕五官与华丽粒子特效',
    promptPrefixEn:
      '3D Chinese donghua CG film still, Unreal Engine 5 cinematic rendering, volumetric god rays, exquisite facial details, silky dynamic hair and cloth physics, dramatic rim light, masterpiece',
    negativePromptEn:
      'low poly, ugly face, muddy texture, 2d flat sketch, extra limbs, text, watermark, blurry',
    accentColor: '#4DA6FF',
  },
  anime_film: {
    name: '新海诚剧场动画',
    tag: '唯美情感',
    description: '通透云层光影、细腻赛璐璐描线与治愈系色彩空气感',
    promptPrefixEn:
      'theatrical anime film frame, Makoto Shinkai and Kyoto Animation inspired lighting, clean cel shading, luminous atmosphere, lens flare, expressive eyes, detailed background art',
    negativePromptEn:
      'photorealistic, 3d cgi, muddy lines, deformed anatomy, watermark, speech bubble, text',
    accentColor: '#FF8A65',
  },
  cyber_noir: {
    name: '赛博暗黑霓虹',
    tag: '科幻悬疑',
    description: '潮湿反光街道、青金与霓虹红冷暖撞色、硬核氛围',
    promptPrefixEn:
      'cyberpunk neo-noir cinema frame, wet neon reflections on asphalt, teal and warm amber lighting contrast, rain mist, futuristic architecture, anamorphic lens flare, high contrast',
    negativePromptEn:
      'bright daylight, pastel cartoon, blurry, deformed face, watermark, text',
    accentColor: '#26C6DA',
  },
  guofeng_ink: {
    name: '东方水墨丹青',
    tag: '仙侠古风',
    description: '工笔重彩与写意烟霞结合，极具东方诗意与肃杀气韵',
    promptPrefixEn:
      'oriental ink wash and heavy color gongbi cinematic art, misty mountain clouds, flowing silk hanfu, gold leaf accents, dramatic chiaroscuro, ethereal atmosphere',
    negativePromptEn:
      'modern clothes, neon sci-fi, western cartoon, deformed face, watermark, text',
    accentColor: '#66BB6A',
  },
};

export const SHOT_SIZE_PRESETS: Record<
  ShotSize,
  { label: string; short: string; tip: string; promptEn: string }
> = {
  ECU: {
    label: '震撼特写',
    short: 'ECU',
    tip: '眼神/关键道具放大，强情绪冲击',
    promptEn: 'extreme close-up shot focusing on eyes or crucial detail, razor-sharp focus, intense emotion',
  },
  CU: {
    label: '情绪近景',
    short: 'CU',
    tip: '肩部以上面部特写，适合台词爆发',
    promptEn: 'close-up cinema film frame from shoulders up, expressive facial micro-expression, soft bokeh background',
  },
  MCU: {
    label: '对话中近景',
    short: 'MCU',
    tip: '胸口以上，短剧对白黄金景别',
    promptEn: 'medium close-up shot from chest up, balanced cinematic framing, crisp subject separation',
  },
  MS: {
    label: '半身动作景',
    short: 'MS',
    tip: '腰部以上，展示肢体动作与交锋',
    promptEn: 'medium shot from waist up, dynamic body posture and hand gesture visible',
  },
  WS: {
    label: '环境全景',
    short: 'WS',
    tip: '交代人物关系与完整空间压迫感',
    promptEn: 'wide establishing shot showing full characters within detailed environment',
  },
  EWS: {
    label: '史诗大远景',
    short: 'EWS',
    tip: '开篇定调或结尾拉远留白悬念',
    promptEn: 'extreme wide aerial cinematic shot, vast scale, atmospheric perspective',
  },
};

export const CAMERA_MOVE_PRESETS: Record<
  CameraMove,
  { label: string; tip: string; videoPromptEn: string }
> = {
  static: {
    label: '稳定静帧',
    tip: '凝视对峙，适合重磅台词定格',
    videoPromptEn: 'locked-off tripod camera, subtle breathing and micro facial motion only',
  },
  push_in: {
    label: '电影慢推',
    tip: '镜头缓缓靠近，层层压迫情绪',
    videoPromptEn: 'slow cinematic dolly push-in toward the subject, building tension',
  },
  pull_out: {
    label: '缓拉揭示',
    tip: '镜头后退，揭晓环境或反转真相',
    videoPromptEn: 'smooth dolly pull-out revealing the surrounding dramatic scene',
  },
  pan_left: {
    label: '向左横摇',
    tip: '跟随视线或展示空间全貌',
    videoPromptEn: 'smooth horizontal camera pan to the left',
  },
  pan_right: {
    label: '向右横摇',
    tip: '自然引导观众视线转移',
    videoPromptEn: 'smooth horizontal camera pan to the right',
  },
  whip_zoom: {
    label: '高能急推',
    tip: '反转瞬间快速冲击聚焦',
    videoPromptEn: 'dramatic fast snap zoom-in for shocking reveal',
  },
  handheld: {
    label: '临场手持',
    tip: '轻微呼吸晃动，增强真实纪实感',
    videoPromptEn: 'subtle handheld cinema camera micro-shake, immersive realism',
  },
};

export const CAMERA_ANGLE_PRESETS: Record<
  CameraAngle,
  { label: string; tip: string; promptEn: string }
> = {
  auto: {
    label: '智能导演机位',
    tip: '按分镜节拍自动搭配过肩/斜侧/仰俯拍，告别千篇一律正面照',
    promptEn: 'dynamic three-quarter cinema framing with natural off-camera eyeline',
  },
  three_quarter: {
    label: '3/4 斜侧构图',
    tip: '电影黄金立体视角，人物朝向斜侧方光源与对手',
    promptEn: 'three-quarter profile angle, head and torso turned 35 degrees off-axis, sculptural key lighting, eyes looking across the scene',
  },
  over_shoulder: {
    label: '过肩反打 (OTS)',
    tip: '带出前景虚化肩背，极具电影对白代入感',
    promptEn: 'over-the-shoulder cinematic reverse shot, blurred foreground shoulder silhouette framing the subject looking toward scene partner',
  },
  side_profile: {
    label: '90° 全侧颜',
    tip: '强烈轮廓光侧脸构图，适合隐忍或氛围镜头',
    promptEn: 'dramatic 90-degree pure side profile view, crisp rim light along nose and jawline, gaze directed horizontally across frame',
  },
  low_angle: {
    label: '低角度仰拍',
    tip: '仰视构图增强人物压迫感与强者气场',
    promptEn: 'dramatic low-angle upward hero shot tilted up from waist level, towering imposing presence, off-camera gaze',
  },
  high_angle: {
    label: '高机位俯拍',
    tip: '俯视构图交代处境孤立或局势压迫',
    promptEn: 'expressive high-angle downward camera perspective looking down at subject inside the environment',
  },
  back_view: {
    label: '背影 / 微回眸',
    tip: '背面走位或半回眸留白，极富高级电影感',
    promptEn: 'cinematic three-quarter back view shot following the character from behind looking toward the distant scene',
  },
  two_shot: {
    label: '双人对峙同框',
    tip: '双方侧向互相凝视，形成空间张力',
    promptEn: 'dynamic two-shot confrontation framing characters angled toward each other in diagonal depth, interacting naturally',
  },
  group_ensemble: {
    label: '多人同框群戏',
    tip: '3人及以上群像层次构图，说话人与旁观角色自然同框互动',
    promptEn: 'cinematic multi-character ensemble staging with foreground, midground and background depth, speaking characters interacting naturally while non-speaking onlookers react in frame',
  },
  dutch_angle: {
    label: '倾斜悬疑角',
    tip: '12度倾斜镜头，放大危机、震惊与失衡感',
    promptEn: 'tilted Dutch angle cinema shot with 12-degree diagonal horizon, dramatic dynamic turn and tense expression',
  },
  front_eye_contact: {
    label: '正视镜头独白',
    tip: '打破第四面墙正对观众直视特写',
    promptEn: 'direct eye-level frontal close-up looking straight toward camera to break the fourth wall',
  },
};

export const CHARACTER_AGE_GROUPS: Record<
  CharacterAgeGroup,
  {
    label: string;
    ageSpan: string;
    maleAgeEn: string;
    femaleAgeEn: string;
    maleFaceEn: string;
    femaleFaceEn: string;
    maleOutfitEn: string;
    femaleOutfitEn: string;
    defaultMaleSpeaker: string;
    defaultFemaleSpeaker: string;
    kokoroPitchMul: number;
  }
> = {
  child: {
    label: '儿童 (6–12岁)',
    ageSpan: '6–12岁',
    maleAgeEn: '8-year-old Chinese boy, small child stature',
    femaleAgeEn: '7-year-old Chinese girl, petite child stature',
    maleFaceEn: 'round innocent child face, bright dark eyes, neat short black hair',
    femaleFaceEn: 'sweet innocent child face, sparkling dark eyes, twin braids with hair clips',
    maleOutfitEn: 'traditional linen tunic or cozy knit sweater',
    femaleOutfitEn: 'pastel quilted dress or delicate embroidered blouse',
    defaultMaleSpeaker: 'cn_child_boy',
    defaultFemaleSpeaker: 'cn_child_girl',
    kokoroPitchMul: 1.18,
  },
  teen: {
    label: '少年 / 少女 (13–19岁)',
    ageSpan: '13–19岁',
    maleAgeEn: '16-year-old Chinese teenage boy, lean youthful build',
    femaleAgeEn: '16-year-old Chinese teenage girl, slender youthful build',
    maleFaceEn: 'clear youthful features, spirited dark eyes, messy dark layered hair',
    femaleFaceEn: 'bright youthful features, lively dark eyes, high ponytail dark hair',
    maleOutfitEn: 'crisp campus jacket or nimble martial apprentice robe',
    femaleOutfitEn: 'pleated academy uniform or vibrant silk tunic',
    defaultMaleSpeaker: 'cn_teen_boy',
    defaultFemaleSpeaker: 'cn_teen_girl',
    kokoroPitchMul: 1.07,
  },
  young: {
    label: '青年主力 (20–36岁)',
    ageSpan: '20–36岁',
    maleAgeEn: '27-year-old Chinese man, calm athletic build',
    femaleAgeEn: '25-year-old Chinese woman, graceful slender build',
    maleFaceEn: 'sharp chiseled features, dark eyes, cleanly styled dark hair',
    femaleFaceEn: 'refined porcelain features, expressive dark eyes, flowing wavy black hair',
    maleOutfitEn: 'tailored dark cinema coat over crisp shirt',
    femaleOutfitEn: 'tailored ivory silk blazer dress',
    defaultMaleSpeaker: 'cn_boss_deep',
    defaultFemaleSpeaker: 'cn_queen_female',
    kokoroPitchMul: 1.0,
  },
  middle: {
    label: '中年实力派 (38–58岁)',
    ageSpan: '38–58岁',
    maleAgeEn: '45-year-old mature Chinese man, broad steady build, composed aura',
    femaleAgeEn: '44-year-old mature Chinese woman, dignified poised posture',
    maleFaceEn: 'weathered resolute jawline, deep wise eyes, subtle laugh lines, neat dark hair with faint silver temples',
    femaleFaceEn: 'elegant mature features, composed warm gaze, low chignon dark hair',
    maleOutfitEn: 'structured dark wool overcoat or dignified patriarch robe',
    femaleOutfitEn: 'emerald jacquard qipao or tailored cashmere coat with jade brooch',
    defaultMaleSpeaker: 'cn_middle_male',
    defaultFemaleSpeaker: 'cn_middle_female',
    kokoroPitchMul: 0.96,
  },
  elder: {
    label: '老年 / 长辈 (60岁+)',
    ageSpan: '60岁+',
    maleAgeEn: '72-year-old elderly Chinese senior man, weathered dignified posture',
    femaleAgeEn: '70-year-old elderly Chinese grandmother, dignified gentle posture',
    maleFaceEn: 'deep character wrinkles, bright sharp elderly eyes, silver-white hair and trimmed white beard',
    femaleFaceEn: 'kind yet sharp elderly features, warm crow-feet wrinkles, neat silver-white hair bun',
    maleOutfitEn: 'embroidered dark silk tang suit or grandmaster Daoist robe',
    femaleOutfitEn: 'burgundy velvet embroidered jacket with antique jade hairpin',
    defaultMaleSpeaker: 'cn_elder_male',
    defaultFemaleSpeaker: 'cn_elder_female',
    kokoroPitchMul: 0.92,
  },
};

export const TRANSITION_PRESETS: Record<
  TransitionType,
  { label: string; xfadeName: string | null }
> = {
  cut: { label: '干脆硬切', xfadeName: null },
  coherent: { label: '连贯', xfadeName: null },
  dissolve: { label: '温柔叠化', xfadeName: 'fade' },
  fade_black: { label: '黑场停顿', xfadeName: 'fadeblack' },
  flash_white: { label: '闪白反转', xfadeName: 'fadewhite' },
};

export const COLOR_GRADE_PRESETS: Record<
  ColorGradePreset,
  { label: string; swatch: string; ffmpegFilter: string }
> = {
  none: {
    label: '原片直出',
    swatch: 'linear-gradient(135deg, #7f8c8d, #bdc3c7)',
    ffmpegFilter: '',
  },
  obsidian_gold: {
    label: '暗黑琥珀金',
    swatch: 'linear-gradient(135deg, #16181f, #e5a93c)',
    ffmpegFilter: 'eq=contrast=1.08:saturation=1.06:brightness=-0.02,colorbalance=rs=0.05:gs=0.01:bs=-0.05:rm=0.03:bm=-0.03,vignette=PI/5',
  },
  suspense_cold: {
    label: '悬疑冷冽蓝',
    swatch: 'linear-gradient(135deg, #0d1b2a, #4da6ff)',
    ffmpegFilter: 'eq=contrast=1.12:saturation=0.82:brightness=-0.03,colorbalance=rs=-0.06:gs=0.01:bs=0.08:rm=-0.04:bm=0.06,vignette=PI/4.5',
  },
  romance_warm: {
    label: '甜宠暖阳橙',
    swatch: 'linear-gradient(135deg, #5a352a, #ffb07c)',
    ffmpegFilter: 'eq=contrast=1.03:saturation=1.12:brightness=0.02,colorbalance=rs=0.07:gs=0.03:bs=-0.04:rh=0.05:gh=0.02',
  },
  hk_neon: {
    label: '港风赛博霓虹',
    swatch: 'linear-gradient(135deg, #164e63, #e11d48)',
    ffmpegFilter: 'eq=contrast=1.14:saturation=1.18,colorbalance=rs=-0.05:gs=0.04:bs=0.07:rh=0.06:bh=-0.04,vignette=PI/4.5',
  },
  guofeng_jade: {
    label: '国风青玉黛',
    swatch: 'linear-gradient(135deg, #1b3b36, #a3b18a)',
    ffmpegFilter: 'eq=contrast=1.06:saturation=0.94,colorbalance=rs=-0.03:gs=0.04:bs=0.02:rh=0.04:gh=0.02',
  },
};

export const SUBTITLE_STYLE_PRESETS: Record<
  SubtitleStyle,
  { label: string; tip: string }
> = {
  viral_bold: {
    label: '短剧爆款粗描边',
    tip: '高对比白字金边，自动避开抖音/快手底部遮挡区',
  },
  cinema_clean: {
    label: '院线极简白字',
    tip: '克制细腻黑影白字，适合横屏电影与质感剧情',
  },
  neon_cyber: {
    label: '赛博青金流光',
    tip: '冷青发光轮廓配高亮字幕，适合科幻与国漫',
  },
  none: {
    label: '关闭内嵌字幕',
    tip: '仅导出外挂 SRT，画面保持纯净',
  },
};

export const EMOTION_PRESETS: Record<
  DialogueEmotion,
  { label: string; pitchMul: number; rateMul: number; instructZh: string }
> = {
  neutral: {
    label: '沉稳自然',
    pitchMul: 1.0,
    rateMul: 1.0,
    instructZh: '语气沉稳冷静，咬字清晰自然，电影对白质感',
  },
  angry: {
    label: '怒火压迫',
    pitchMul: 1.04,
    rateMul: 1.12,
    instructZh: '语气充满怒火与强势压迫感，掷地有声，富有爆发力',
  },
  sad: {
    label: '隐忍低落',
    pitchMul: 0.94,
    rateMul: 0.88,
    instructZh: '声音低沉伤感，隐忍克制，带有一丝哽咽和无奈',
  },
  shocked: {
    label: '震惊失态',
    pitchMul: 1.09,
    rateMul: 1.15,
    instructZh: '极度震惊慌乱，呼吸略急促，不可置信的语气',
  },
  tender: {
    label: '温柔深情',
    pitchMul: 0.98,
    rateMul: 0.92,
    instructZh: '语气温柔深情，细腻宠溺，语速舒缓柔和',
  },
  sarcastic: {
    label: '冷笑嘲讽',
    pitchMul: 1.02,
    rateMul: 0.96,
    instructZh: '轻蔑冷笑，居高临下地讽刺嘲弄，尾音略带挑衅',
  },
  whisper: {
    label: '压低耳语',
    pitchMul: 0.92,
    rateMul: 0.85,
    instructZh: '压低嗓音，神秘危险的贴耳低语，极具压迫感',
  },
};

export interface QwenSpeakerMeta {
  id: string;
  label: string;
  kokoroSid: string;
  gender: CharacterGender;
  ageGroup: CharacterAgeGroup;
  archetype: string;
  sampleLine: string;
}

export const QWEN3_TTS_SPEAKERS: readonly QwenSpeakerMeta[] = [
  {
    id: 'cn_child_boy',
    label: '童声男娃 · 清脆天真 (普通话 · 男童 6–12岁)',
    kokoroSid: 'sid-95',
    gender: 'male',
    ageGroup: 'child',
    archetype: '古灵精怪男童/萌娃',
    sampleLine: '师父你看，我刚才在后山捡到一块会发光的石头，它好像在叫我呢！',
  },
  {
    id: 'cn_child_girl',
    label: '童声女娃 · 软萌奶甜 (普通话 · 女童 6–12岁)',
    kokoroSid: 'sid-18',
    gender: 'female',
    ageGroup: 'child',
    archetype: '软萌可爱女童/萌娃',
    sampleLine: '哥哥别走太快呀，天都快黑了，我们拉着手一起回家好不好？',
  },
  {
    id: 'cn_teen_boy',
    label: '热血少年 · 清亮青涩 (普通话 · 少年 13–19岁)',
    kokoroSid: 'sid-95',
    gender: 'male',
    ageGroup: 'teen',
    archetype: '热血不屈少年',
    sampleLine: '就算所有人都看不起我，今天我也要靠自己的拳头赢给他们看！',
  },
  {
    id: 'cn_teen_girl',
    label: '灵动少女 · 清甜娇俏 (普通话 · 少女 13–19岁)',
    kokoroSid: 'sid-18',
    gender: 'female',
    ageGroup: 'teen',
    archetype: '青春灵动少女',
    sampleLine: '哼，你以为躲在这里我就找不到你啦？快把秘密老实交代出来！',
  },
  {
    id: 'cn_hero_young',
    label: '青年男主 · 清朗侠气 (普通话 · 青年男)',
    kokoroSid: 'sid-95',
    gender: 'male',
    ageGroup: 'young',
    archetype: '清朗青年男主',
    sampleLine: '这把剑陪我走过三年风雪，今日在所有人面前，是时候讨回公道了。',
  },
  {
    id: 'cn_boss_deep',
    label: '沉稳霸总 · 低沉磁性 (普通话 · 青年男)',
    kokoroSid: 'sid-60',
    gender: 'male',
    ageGroup: 'young',
    archetype: '隐忍掌权男主',
    sampleLine: '所有的筹码都已经摆上桌面，从现在开始，这里的规矩由我来定。',
  },
  {
    id: 'cn_rival_cold',
    label: '冷峻反派 · 清冽压迫 (普通话 · 青年男)',
    kokoroSid: 'sid-72',
    gender: 'male',
    ageGroup: 'young',
    archetype: '锋利傲慢反派',
    sampleLine: '凭你现在这副狼狈样子，也敢在我面前谈条件？简直可笑至极。',
  },
  {
    id: 'cn_warm_male',
    label: '温柔男主 · 温润儒雅 (普通话 · 青年男)',
    kokoroSid: 'sid-88',
    gender: 'male',
    ageGroup: 'young',
    archetype: '深情守护暖男',
    sampleLine: '别怕，只要我还站在这里，就绝不会让任何人伤你分毫。',
  },
  {
    id: 'cn_queen_female',
    label: '御姐女主 · 清脆果断 (普通话 · 青年女)',
    kokoroSid: 'sid-12',
    gender: 'female',
    ageGroup: 'young',
    archetype: '果决气场女主',
    sampleLine: '今天的每一笔账我都记在心里，谁要是敢越界半步，后果自负。',
  },
  {
    id: 'cn_sweet_female',
    label: '温柔女主 · 细腻知性 (普通话 · 青年女)',
    kokoroSid: 'sid-18',
    gender: 'female',
    ageGroup: 'young',
    archetype: '外柔内刚女主',
    sampleLine: '夜色已经很深了，不管明天等待我们的是什么，我都陪你一起面对。',
  },
  {
    id: 'cn_villain_female',
    label: '冷艳反派 · 锐利腹黑 (普通话 · 青年女)',
    kokoroSid: 'sid-32',
    gender: 'female',
    ageGroup: 'young',
    archetype: '心机冷艳女反派',
    sampleLine: '真可惜啊，你费尽心机守了这么多年的位置，今晚起就彻底归我了。',
  },
  {
    id: 'cn_middle_male',
    label: '中年硬汉 · 厚重稳健 (普通话 · 中年男 38–58岁)',
    kokoroSid: 'sid-60',
    gender: 'male',
    ageGroup: 'middle',
    archetype: '成熟父亲/掌舵者',
    sampleLine: '有些责任躲不掉，天塌下来，自有我这个当爹的替你们顶着。',
  },
  {
    id: 'cn_middle_female',
    label: '端庄贵妇 · 温润大气 (普通话 · 中年女 38–58岁)',
    kokoroSid: 'sid-45',
    gender: 'female',
    ageGroup: 'middle',
    archetype: '豪门夫人/慈母',
    sampleLine: '外面的风雨再大也别慌，有我在一天，这个家就绝不会散。',
  },
  {
    id: 'cn_narrator_epic',
    label: '史诗旁白 · 浑厚大气 (普通话 · 旁白男)',
    kokoroSid: 'sid-88',
    gender: 'male',
    ageGroup: 'middle',
    archetype: '全剧解说与旁白',
    sampleLine: '千年前的一场恩怨改写了所有人的命运，而新的风暴正在悄然降临。',
  },
  {
    id: 'cn_elder_male',
    label: '威严长老 · 沧桑浑厚 (普通话 · 老年男 60+)',
    kokoroSid: 'sid-72',
    gender: 'male',
    ageGroup: 'elder',
    archetype: '宗门老祖/爷爷',
    sampleLine: '年轻人切莫急躁，老夫活了七十余载，真正的强者在风雪里站得住脚。',
  },
  {
    id: 'cn_elder_female',
    label: '慈祥太后 · 温和沧桑 (普通话 · 老年女 60+)',
    kokoroSid: 'sid-32',
    gender: 'female',
    ageGroup: 'elder',
    archetype: '奶奶/太后',
    sampleLine: '好孩子快过来，奶奶这双眼睛看了一辈子人，是非曲直心里明镜似的。',
  },
];

const MANDARIN_SPEAKER_ALIASES: Record<string, string> = {
  uncle_fu: 'cn_boss_deep',
  dylan: 'cn_hero_young',
  eric: 'cn_rival_cold',
  ryan: 'cn_narrator_epic',
  aiden: 'cn_warm_male',
  vivian: 'cn_queen_female',
  serena: 'cn_sweet_female',
  'zh-male-1': 'cn_boss_deep',
  'zh-male-2': 'cn_rival_cold',
  'zh-female-1': 'cn_queen_female',
  'zh-female-2': 'cn_sweet_female',
};

const FEMALE_ATTR_RE =
  /\b(woman|female|girl|lady|heiress|wife|sister|mother|actress|queen|princess|grandma|grandmother|aunt)\b|女|姐|妹|妻|妈|母|千金|小姐|公主|夫人|姑娘|少女|奶奶|太后|婆婆|阿姨/i;
const MALE_ATTR_RE =
  /\b(man|male|boy|gentleman|husband|brother|father|actor|king|prince|grandpa|grandfather|uncle|patriarch)\b|男|哥|弟|夫|父|爹|少爷|大叔|先生|公子|师兄|师弟|宗主|爷爷|老祖|老夫/i;

export function normalizeMandarinSpeakerId(rawId?: string): string {
  const raw = rawId?.trim();
  if (!raw) return 'cn_boss_deep';
  const validIds = new Set<string>(QWEN3_TTS_SPEAKERS.map((s) => s.id));
  if (validIds.has(raw)) return raw;
  const alias = MANDARIN_SPEAKER_ALIASES[raw.toLowerCase()];
  if (alias) return alias;
  const bySid = QWEN3_TTS_SPEAKERS.find((s) => s.kokoroSid === raw);
  return bySid ? bySid.id : 'cn_boss_deep';
}

export function inferCharacterGender(
  char: Pick<CharacterAsset, 'gender' | 'name' | 'bio' | 'visualAnchors'>,
): CharacterGender {
  if (char.gender === 'male' || char.gender === 'female') {
    return char.gender;
  }
  const layers = [
    char.visualAnchors?.ageAndBuild ?? '',
    `${char.bio ?? ''} ${char.name ?? ''}`,
    `${char.visualAnchors?.faceAndHair ?? ''} ${char.visualAnchors?.outfit ?? ''}`,
  ];
  for (const text of layers) {
    const hasFemale = FEMALE_ATTR_RE.test(text);
    const hasMale = MALE_ATTR_RE.test(text);
    if (hasFemale && !hasMale) return 'female';
    if (hasMale && !hasFemale) return 'male';
  }
  if (layers.some((t) => FEMALE_ATTR_RE.test(t))) return 'female';
  return 'male';
}

export function inferCharacterAgeGroup(
  char: Pick<CharacterAsset, 'ageGroup' | 'name' | 'bio' | 'visualAnchors'>,
): CharacterAgeGroup {
  if (char.ageGroup) return char.ageGroup;
  const combined = `${char.visualAnchors?.ageAndBuild ?? ''} ${char.visualAnchors?.faceAndHair ?? ''} ${char.name ?? ''} ${char.bio ?? ''}`;

  const ageMatch =
    combined.match(/\b(\d{1,2})\s*-?\s*year-old\b/i) ??
    combined.match(/(\d{1,2})\s*岁/);
  if (ageMatch?.[1]) {
    const num = Number.parseInt(ageMatch[1], 10);
    if (num > 0 && num <= 12) return 'child';
    if (num >= 13 && num <= 19) return 'teen';
    if (num >= 20 && num <= 37) return 'young';
    if (num >= 38 && num <= 59) return 'middle';
    if (num >= 60) return 'elder';
  }

  if (/(?:男童|女童|儿童|萌娃|幼童|小道童|小孩|幼年|\bchild\b|\bkid\b|\btoddler\b|\blittle\s+(?:boy|girl)\b)/i.test(combined)) {
    return 'child';
  }
  if (/(?:老年|年迈|苍老|银发|白发|爷爷|奶奶|外公|外婆|太后|太上长老|老祖|老夫|老者|老先生|长老|\belderly\b|\bsenior\b|\bold\s+(?:man|woman|master|grandma|grandpa)\b|\b(?:silver|white)\s+hair\b)/i.test(combined)) {
    return 'elder';
  }
  if (/(?:中年|父亲|母亲|爸爸|妈妈|大叔|阿姨|夫人|伯父|伯母|婆婆|公公|掌舵|家主|\bmiddle[- ]?aged\b|\bmature\s+(?:man|woman|father|mother)\b)/i.test(combined)) {
    return 'middle';
  }
  if (/(?:少年|少女|高中生|学生|青春|校园|师弟|师妹|\bteen(?:age|ager)?\b|\badolescent\b|\bhigh\s+school\b)/i.test(combined)) {
    return 'teen';
  }
  return 'young';
}

export function resolveCharacterLockedVoice(char: CharacterAsset): {
  speakerId: string;
  gender: CharacterGender;
  ageGroup: CharacterAgeGroup;
  kokoroSid: string;
  kokoroPitchMul: number;
} {
  const gender = inferCharacterGender(char);
  const ageGroup = inferCharacterAgeGroup(char);
  const norm = normalizeMandarinSpeakerId(char.voice?.speakerId);
  const matched = QWEN3_TTS_SPEAKERS.find((s) => s.id === norm);
  const pitchMul = CHARACTER_AGE_GROUPS[ageGroup].kokoroPitchMul;

  if (char.voice?.refAudioPath) {
    return {
      speakerId: norm,
      gender,
      ageGroup,
      kokoroSid: matched?.kokoroSid ?? (gender === 'female' ? 'sid-12' : 'sid-60'),
      kokoroPitchMul: pitchMul,
    };
  }

  if (
    matched &&
    matched.gender === gender &&
    (matched.ageGroup === ageGroup || (!char.ageGroup && ageGroup === 'young' && matched.ageGroup === 'middle'))
  ) {
    return {
      speakerId: matched.id,
      gender,
      ageGroup,
      kokoroSid: matched.kokoroSid,
      kokoroPitchMul: pitchMul,
    };
  }

  if (char.role === 'narrator' && gender === 'male' && ageGroup !== 'child' && ageGroup !== 'elder') {
    const narratorMeta = QWEN3_TTS_SPEAKERS.find((s) => s.id === 'cn_narrator_epic')!;
    return {
      speakerId: narratorMeta.id,
      gender,
      ageGroup,
      kokoroSid: narratorMeta.kokoroSid,
      kokoroPitchMul: pitchMul,
    };
  }

  const contextText = `${char.name} ${char.bio} ${char.visualAnchors?.ageAndBuild ?? ''}`;
  let fallbackId: string;
  if (ageGroup === 'child') {
    fallbackId = gender === 'female' ? 'cn_child_girl' : 'cn_child_boy';
  } else if (ageGroup === 'teen') {
    fallbackId = gender === 'female' ? 'cn_teen_girl' : 'cn_teen_boy';
  } else if (ageGroup === 'middle') {
    fallbackId = gender === 'female' ? 'cn_middle_female' : 'cn_middle_male';
  } else if (ageGroup === 'elder') {
    fallbackId = gender === 'female' ? 'cn_elder_female' : 'cn_elder_male';
  } else if (gender === 'female') {
    if (char.role === 'antagonist' || /腹黑|恶毒|反派|冷艳|嚣张/u.test(contextText)) {
      fallbackId = 'cn_villain_female';
    } else if (char.role === 'protagonist' || /总裁|女皇|御姐|掌门/u.test(contextText)) {
      fallbackId = 'cn_queen_female';
    } else {
      fallbackId = 'cn_sweet_female';
    }
  } else if (char.role === 'narrator') {
    fallbackId = 'cn_narrator_epic';
  } else if (char.role === 'antagonist') {
    fallbackId = 'cn_rival_cold';
  } else if (/温润|守护|暖|书生|师兄/u.test(contextText)) {
    fallbackId = 'cn_warm_male';
  } else if (/少年|剑|侠|清朗/u.test(contextText)) {
    fallbackId = 'cn_hero_young';
  } else {
    fallbackId = 'cn_boss_deep';
  }

  const fbMeta = QWEN3_TTS_SPEAKERS.find((s) => s.id === fallbackId) ?? QWEN3_TTS_SPEAKERS[5];
  return {
    speakerId: fbMeta.id,
    gender,
    ageGroup,
    kokoroSid: fbMeta.kokoroSid,
    kokoroPitchMul: pitchMul,
  };
}

export function buildDefaultVoicePreviewLine(
  char: Pick<CharacterAsset, 'name' | 'role' | 'gender' | 'ageGroup' | 'bio' | 'visualAnchors' | 'voice'>,
  project?: Pick<DramaProject, 'genre' | 'title' | 'shots'>,
  variantIndex = 0,
): string {
  const locked = resolveCharacterLockedVoice(char as CharacterAsset);
  const cleanName = char.name?.trim() || '我';
  const shotLine =
    variantIndex === 0
      ? project?.shots.find((s) => s.dialogue?.speakerId === (char as CharacterAsset).id)?.dialogue?.text?.trim()
      : undefined;
  if (shotLine) return shotLine;

  const emotion = char.voice?.defaultEmotion ?? 'neutral';
  const pools: Record<string, string[]> = {
    cn_child_boy: [
      `师父别走，我刚才好像看见那块古玉自己动了一下！`,
      `我叫${cleanName}，别看我年纪小，保护大家的本事可一点都不差！`,
      `坏人休想欺负姐姐，等我长大了一定把你们通通赶跑！`,
    ],
    cn_child_girl: [
      `哥哥你看，天上的星星今天好像都在冲我们眨眼睛呢！`,
      `我是${cleanName}呀，拉好我的手，我们就永远不会走散啦！`,
      `别难过好不好，我把最甜的糖果分一半给你。`,
    ],
    cn_teen_boy: [
      `就算所有人都嘲笑我${cleanName}，这一战我也绝不退半步！`,
      `今天的屈辱我记下了，用不了多久，我会亲手把失去的全赢回来！`,
      `只要剑还在手里，就没有翻不过去的山！`,
    ],
    cn_teen_girl: [
      `喂，你站住！刚才明明是你先动的手，现在想装作没事人吗？`,
      `别以为我好欺负，我${cleanName}决定的事，九头牛都拉不回来！`,
      `哼，真巧啊，我们又在这里碰面了，这次你可别想再躲开！`,
    ],
    cn_hero_young: [
      `三年蛰伏只等今朝，我是${cleanName}，这里的恩怨今天一并清算。`,
      `这一步既然已经踏出，便再没有回头的道理。`,
      `剑出无悔，敢伤我身边之人，就要做好付出代价的准备。`,
    ],
    cn_boss_deep: [
      `给你三秒钟收回刚才的话，否则从今往后，这里不再有你的立足之地。`,
      `我是${cleanName}，所有人的筹码我已经看穿，现在轮到我出牌了。`,
      `不动声色，不代表好欺负；真动起手来，没人能全身而退。`,
    ],
    cn_rival_cold: [
      `真是可笑，凭你现在的分量，也配跟我${cleanName}谈条件？`,
      `别挣扎了，从你踏进这道门开始，结局就已经写好了。`,
      `弱者的愤怒一文不值，有本事就拿出真本事让我看看。`,
    ],
    cn_warm_male: [
      `别担心，外面的流言交给我处理，你只需要安心站在我身后。`,
      `无论发生什么，我${cleanName}今天都会护你周全。`,
      `雨这么大，先把伞拿好，剩下的路我陪你一起走完。`,
    ],
    cn_queen_female: [
      `本小姐的底线不容任何人试探，既然你们不守规矩，那就按我的规矩办。`,
      `记住我的名字，${cleanName}；今天这笔账，我会连本带利讨回来。`,
      `别拿那套虚情假意来糊弄我，真相如何，我比谁都清楚。`,
    ],
    cn_sweet_female: [
      `谢谢你一直陪在我身边，如果没有你，我真不知道该怎么撑过去。`,
      `哪怕前路风雨再急，只要你在，我就什么都不怕了。`,
      `夜已经深了，先歇一歇吧，明天的难关我们一起想办法。`,
    ],
    cn_villain_female: [
      `真是令人感动的姐妹情深呢，可惜今晚过后，这一切都要换主人了。`,
      `你以为赢了一局就能高枕无忧？游戏才刚刚开始，好好享受吧。`,
      `怪只怪你自己太天真，把最致命的把柄亲手送到了我手里。`,
    ],
    cn_middle_male: [
      `年轻人把脚步站稳了，这世上最难守的不是名利，而是问心无愧。`,
      `只要还有我${cleanName}一口气在，家里就轮不到外人来指手画脚！`,
      `当年的旧账迟早要算清，但不是靠一时冲动，要一击致命。`,
    ],
    cn_middle_female: [
      `在外面受了什么委屈，回家尽管和妈说，咱们家不惹事也不怕事。`,
      `我在这个家里操持半生，是真是假，一眼就能看得明明白白。`,
      `体面是自己挣来的，谁要是敢踩着我孩子的尊严往上爬，我绝不答应。`,
    ],
    cn_narrator_epic: [
      `命运的齿轮自这一夜悄然转动，没人料到，眼前的平静即将被彻底撕碎。`,
      `所有隐忍多年的秘密与野心，都将在今晚这场风暴中迎面相撞。`,
      `一段尘封已久的过往正浮出水面，而真正的较量，此刻才刚刚拉开序幕。`,
    ],
    cn_elder_male: [
      `莫要轻举妄动，老夫在这江湖沉浮七十载，什么风浪没见识过。`,
      `年轻人火气太盛容易吃亏，记住，沉住气才能笑到最后。`,
      `这一局暗藏杀机，若想破局，须得先看清背后真正下棋的人是谁。`,
    ],
    cn_elder_female: [
      `乖孩子别哭，只要奶奶还在这把老骨头，就没人敢把你赶出这道门。`,
      `老太婆我活了一大把年纪，家里谁是忠心谁怀鬼胎，心里跟明镜一样。`,
      `往后的日子还长着呢，抬起头来，咱们家的人可不兴让人瞧扁。`,
    ],
  };

  const emotionTail: Partial<Record<DialogueEmotion, string>> = {
    angry: '，立刻给我个交代！',
    whisper: '，嘘……这件事千万别让第三个人知道。',
  };

  const list = pools[locked.speakerId] ?? pools.cn_boss_deep;
  let line = list[Math.abs(variantIndex) % list.length];
  if (variantIndex === 0 && char.bio?.trim() && !char.bio.includes('补充角色') && !char.bio.includes('AI一键生成')) {
    const snippet = char.bio.trim().replace(/[。！？!?.]+$/, '').slice(0, 18);
    if (snippet && emotion === 'angry' && emotionTail.angry) {
      line = `别逼我出手——${line}`;
    }
  } else if (emotion === 'whisper' && variantIndex > 0 && emotionTail.whisper) {
    line = `${line.replace(/[。！？!?.]+$/, '')}${emotionTail.whisper}`;
  }
  return line;
}

export const BEAT_LABELS: Record<BeatTag, { label: string; color: string }> = {
  hook: { label: '3秒黄金钩子', color: '#EF5350' },
  setup: { label: '人物冲突铺垫', color: '#4DA6FF' },
  escalation: { label: '冲突持续升级', color: '#F5B041' },
  twist: { label: '高能反转', color: '#E5A93C' },
  climax: { label: '爽点爆发', color: '#FF7043' },
  cliffhanger: { label: '卡点留悬念', color: '#AB47BC' },
};

export const KOKORO_CHINESE_SPEAKERS = [
  { id: 'sid-60', label: '沉稳男主 · 低沉磁性 (男 sid-60)' },
  { id: 'sid-72', label: '冷峻反派 · 锋利压迫 (男 sid-72)' },
  { id: 'sid-88', label: '磁性旁白 · 浑厚质感 (男 sid-88)' },
  { id: 'sid-95', label: '阳光青年 · 清朗少年 (男 sid-95)' },
  { id: 'sid-12', label: '御姐女主 · 知性干练 (女 sid-12)' },
  { id: 'sid-18', label: '甜美少女 · 灵动温柔 (女 sid-18)' },
  { id: 'sid-32', label: '悬疑女声 · 神秘冷静 (女 sid-32)' },
  { id: 'sid-45', label: '亲和女配 · 自然清晰 (女 sid-45)' },
] as const;

export const RECOMMENDED_16GB_MODELS = [
  {
    role: '编剧与结构化导演 (LLM)',
    engine: 'llama.cpp (llama-server.exe)',
    model: 'Qwen3-8B-Instruct-Q4_K_M.gguf 或 Qwen3-14B-Instruct-Q4_K_M.gguf',
    vram: '约 6GB – 9.5GB VRAM',
    note: '原生 GBNF JSON Schema 强约束，中文短剧网感极佳且显存充裕',
  },
  {
    role: '商业定妆与分镜生图',
    engine: 'ComfyUI',
    model: 'FLUX.1-schnell-fp8 / Z-Image-Turbo (~6B) + PuLID-FLUX 锁脸',
    vram: '约 9GB – 12GB VRAM',
    note: '16GB 显存 4~8 步极速出图，配合 PuLID / Kontext 锁定角色五官服装不漂移',
  },
  {
    role: '首尾帧 AI 动态视频',
    engine: 'ComfyUI',
    model: 'Wan 2.2 TI2V-5B (或 Wan2.2-I2V-14B Q5_K_M / LTX-2.5 FP8)',
    vram: '约 11GB – 14.5GB VRAM',
    note: '专为消费级 16GB 显存优化，软件自动先停 LLM 再调度 ComfyUI 防爆显存',
  },
  {
    role: '零显存高音质配音',
    engine: 'Sherpa-ONNX / IndexTTS 2.5',
    model: 'Kokoro Multi-Lang v1.1 ONNX (CPU 0GB VRAM) 或 IndexTTS 2.5',
    vram: '0GB VRAM (CPU) / ~3GB (IndexTTS)',
    note: '内置 Windows 语音立即可用；升级 Kokoro 或 IndexTTS 可获商业级情绪与音色克隆',
  },
];

function makeCharacter(
  id: string,
  name: string,
  role: CharacterAsset['role'],
  bio: string,
  ageAndBuild: string,
  faceAndHair: string,
  outfit: string,
  signatureItem: string,
  speakerId: string,
  rate: number,
  defaultEmotion: DialogueEmotion,
  seed: number,
  gender?: CharacterGender,
): CharacterAsset {
  const compiledPromptEn = `${ageAndBuild}, ${faceAndHair}, wearing ${outfit}, ${signatureItem}`;
  const resolvedGender =
    gender ??
    inferCharacterGender({
      name,
      bio,
      visualAnchors: { ageAndBuild, faceAndHair, outfit, signatureItem, compiledPromptEn },
    });
  return {
    id,
    name,
    role,
    gender: resolvedGender,
    bio,
    visualAnchors: {
      ageAndBuild,
      faceAndHair,
      outfit,
      signatureItem,
      compiledPromptEn,
    },
    voice: { speakerId, rate, defaultEmotion },
    seed,
    locked: true,
  };
}

function makeLocation(
  id: string,
  name: string,
  timeOfDay: string,
  atmosphere: string,
  visualPromptEn: string,
): LocationAsset {
  return {
    id,
    name,
    timeOfDay,
    atmosphere,
    visualPromptEn,
    locked: true,
  };
}

function makeTurn(
  id: string,
  char: CharacterAsset,
  text: string,
  emotion: DialogueEmotion,
): ShotDialogueLine {
  return {
    id,
    speakerId: char.id,
    speakerName: char.name,
    text,
    emotion,
  };
}

function buildShot(
  partial: Omit<ShotItem, 'takes' | 'status' | 'negativePromptEn'> & { negativePromptEn?: string },
): ShotItem {
  const normalizedLines: ShotDialogueLine[] | undefined =
    partial.dialogueLines && partial.dialogueLines.length > 0
      ? partial.dialogueLines
      : partial.dialogue
        ? [
            {
              id: 'line_1',
              speakerId: partial.dialogue.speakerId,
              speakerName: partial.dialogue.speakerName,
              text: partial.dialogue.text,
              emotion: partial.dialogue.emotion,
            },
          ]
        : undefined;
  const firstLine = normalizedLines?.[0];
  return {
    ...partial,
    dialogueLines: normalizedLines,
    dialogue:
      firstLine
        ? {
            speakerId: firstLine.speakerId,
            speakerName: firstLine.speakerName,
            text: firstLine.text,
            emotion: firstLine.emotion,
          }
        : undefined,
    negativePromptEn:
      partial.negativePromptEn ??
      'deformed face, extra fingers, watermark, text, blurry, low quality',
    takes: [],
    status: 'draft',
  };
}

export const GENRE_TEMPLATES: GenreTemplate[] = [
  {
    id: 'revenge',
    name: '都市逆袭爽剧',
    badge: '竖屏爆款 TOP1',
    recommendedAspect: '9:16',
    recommendedStyle: 'cinematic_realism',
    description: '开局3秒当众受辱，极速身份亮牌反转打脸，情绪爽感拉满',
    sampleTitle: '《隐龙归来：天价拍卖会》',
    sampleIdea:
      '隐退千亿财阀继承人林默伪装外卖员出席妻子家宴，却被势利大舅哥当众撕毁离婚协议泼红酒。下一秒，全城首富推门跪迎，手中黑卡震惊全场。',
    sampleLogline: '三年隐忍只为守候，一朝亮牌全城颤抖。',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const c1 = makeCharacter(
        'char_linmo',
        '林默',
        'protagonist',
        '看似落魄的隐世财阀继承人，眼神深邃克制，气场内敛锋利',
        '27-year-old Chinese man, lean athletic build, calm dominant posture',
        'sharp jawline, dark short neatly parted hair, deep piercing eyes, faint eyebrow scar',
        'tailored charcoal black wool trench coat over dark turtleneck shirt',
        'matte black obsidian dragon signet ring on right index finger',
        'cn_boss_deep',
        0.96,
        'neutral',
        104821,
      );
      const c2 = makeCharacter(
        'char_zhouhao',
        '周浩',
        'antagonist',
        '骄横跋扈的豪门纨绔，眼里只有利益，嘴角常挂刻薄冷笑',
        '30-year-old Chinese man, smug upright stance',
        'slicked-back shiny hair, narrow arrogant eyes, sneering expression',
        'flashy burgundy velvet dinner jacket with gold lapel pin',
        'chunky gold mechanical wristwatch',
        'cn_rival_cold',
        1.05,
        'sarcastic',
        208914,
      );
      const c3 = makeCharacter(
        'char_suqing',
        '苏晴',
        'supporting',
        '外冷内热的女总裁，被迫在家族与丈夫之间抉择，眼神复杂动容',
        '26-year-old Chinese woman, slender graceful posture',
        'long wavy chestnut hair, porcelain skin, expressive worried eyes',
        'ivory silk evening blazer dress with pearl earrings',
        'delicate silver bracelet',
        'cn_queen_female',
        1.0,
        'shocked',
        319402,
      );
      const c4 = makeCharacter(
        'char_suelder',
        '苏老爷子',
        'supporting',
        '寿宴主座上的苏家老太爷，目光沉稳却暗中冷眼旁观晚辈争斗',
        '72-year-old elderly Chinese senior man, dignified patriarch posture',
        'silver-white neatly combed hair, trimmed white beard, wise sharp eyes',
        'burgundy embroidered silk tang suit',
        'carved dragon-head jade walking cane',
        'cn_elder_male',
        0.92,
        'neutral',
        348811,
      );
      const loc1 = makeLocation(
        'loc_banquet',
        '云顶豪门宴会厅',
        '夜晚 · 水晶吊灯暖金光',
        '奢华压迫感，金碧辉煌与暗角冷光形成阶层反差',
        'luxury penthouse banquet hall at night, warm crystal chandeliers, dark marble pillars, champagne glasses, dramatic gold and obsidian shadows',
      );
      const cleanIdea = idea.trim() || '当众受辱后的极限反转时刻';
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '红酒泼地·当众发难交锋',
          durationSec: 5.8,
          shotSize: 'CU',
          cameraMove: 'whip_zoom',
          cameraAngle: 'group_ensemble',
          transitionIn: 'cut',
          characterIds: [c2.id, c1.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '宾客围成半圈举杯冷眼旁观窃窃私语',
          visualDescriptionZh: `开局冲突：周浩将半杯红酒狠狠泼在离婚协议上，苏晴急步欲拦，林默袖手旁观冷眼迎视（核心：${cleanIdea.slice(0, 24)}）`,
          visualPromptEn:
            'dramatic banquet confrontation as arrogant man splashes red wine onto torn contract while calm hero stands unmoved beside anxious woman and watching guests',
          dialogueLines: [
            makeTurn('line_1', c2, '一个送外卖的废物，也配坐我苏家寿宴的主桌？把字签了滚出去！', 'sarcastic'),
            makeTurn('line_2', c3, '周浩你住手！今天是爷爷七十大寿，非要在这时候撒野吗？', 'angry'),
          ],
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '寿宴暗流·老太爷冷眼旁观',
          durationSec: 5.6,
          shotSize: 'MCU',
          cameraMove: 'push_in',
          cameraAngle: 'group_ensemble',
          transitionIn: 'dissolve',
          characterIds: [c4.id, c3.id, c1.id],
          locationId: loc1.id,
          extrasDescription: '宴会厅侍者僵在角落不敢上前',
          visualDescriptionZh: '苏老爷子拄着玉杖端坐主位，苏晴紧攥裙摆强忍泪意，林默微微垂眸暗中捏紧黑曜石戒',
          visualPromptEn:
            'elderly patriarch seated solemnly holding dragon cane while anxious woman and silent calm husband exchange tense glance under warm chandeliers',
          dialogueLines: [
            makeTurn('line_1', c4, '闹够了没有？苏家的体面，今天都让你们丢尽了。', 'neutral'),
            makeTurn('line_2', c1, '爷爷放心，今天谁的账，我会一笔一笔算清楚。', 'whisper'),
          ],
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '擦去酒渍·龙纹黑戒显露',
          durationSec: 4.8,
          shotSize: 'ECU',
          cameraMove: 'push_in',
          cameraAngle: 'three_quarter',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '林默从容抽纸擦拭袖口酒渍，右手黑曜石龙纹戒泛出幽冷金光，周浩却依旧不屑冷笑',
          visualPromptEn:
            'close shot of protagonist wiping red wine off black wool sleeve revealing obsidian dragon signet ring as smug rival sneers in soft background blur',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '我隐忍三年只是不想让苏晴为难，既然你们不留退路，这戏就不必演了。',
            emotion: 'neutral',
          },
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '金门骤开·全场死寂亮牌',
          durationSec: 6.4,
          shotSize: 'WS',
          cameraMove: 'pull_out',
          cameraAngle: 'group_ensemble',
          transitionIn: 'flash_white',
          characterIds: [c1.id, c2.id, c3.id, c4.id],
          locationId: loc1.id,
          extrasDescription: '十名黑衣保镖推开双开鎏金大门逆光列队而入，满堂宾客骇然起立',
          visualDescriptionZh: '鎏金大门轰然推开，天穹仪仗列队跪迎，周浩手中酒杯骤然跌碎，苏老爷子震撼起身',
          visualPromptEn:
            'wide dramatic banquet hall as golden double doors swing open revealing row of black-suited bodyguards while shocked rival drops glass and elder patriarch stands in awe',
          dialogueLines: [
            makeTurn('line_1', c2, '这怎么可能……天穹集团的至尊仪仗队，怎么会对一个外卖员低头？！', 'shocked'),
            makeTurn('line_2', c4, '那枚黑曜石龙戒……难道传闻中掌管半城命脉的隐龙真君，就是林默？！', 'shocked'),
          ],
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '黑卡落桌·百亿撤资反杀',
          durationSec: 6.2,
          shotSize: 'CU',
          cameraMove: 'push_in',
          cameraAngle: 'over_shoulder',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '保镖恭敬垂首立于两侧，其余宾客屏息凝视',
          visualDescriptionZh: '林默指尖将纯黑鎏金黑卡推至桌面，周浩面如死灰跪倒在地，苏晴眼眶泛红望向丈夫背影',
          visualPromptEn:
            'over-the-shoulder shot as composed hero slides matte black gold VIP card across marble table toward pale trembling rival while emotional woman watches behind',
          dialogueLines: [
            makeTurn('line_1', c1, '从现在起，周氏集团旗下所有百亿合作项目，全线撤资清算。', 'angry'),
            makeTurn('line_2', c3, '林默……原来这三年来，一直暗中护着我和公司的人是你！', 'sad'),
          ],
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '加密密电·下集风云再起',
          durationSec: 5.0,
          shotSize: 'MS',
          cameraMove: 'pull_out',
          cameraAngle: 'back_view',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '宴会厅长廊尽头灯光次第亮起',
          visualDescriptionZh: '林默接起震动加密手机步入夜色长廊，苏晴追步停在光影交界处目送他回眸',
          visualPromptEn:
            'three-quarter back view of protagonist walking into moody corridor holding glowing encrypted smartphone while stunned woman pauses in golden doorway',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '京城那帮老狐狸终于坐不住了吗？明天一早，替我备机回京。',
            emotion: 'neutral',
          },
        }),
      ];

      return {
        scriptSummary: `【商业短剧《${title}》】通过四位性格与年龄跨度鲜明的角色构筑宴会群像戏，每镜自然承接多轮对白交锋，先抑后扬引爆高能身份反转。`,
        characters: [c1, c2, c3, c4],
        locations: [loc1],
        shots,
      };
    },
  },
  {
    id: 'suspense',
    name: '高能悬疑反转',
    badge: '烧脑高完播',
    recommendedAspect: '9:16',
    recommendedStyle: 'cyber_noir',
    description: '密室/雨夜/记忆盲区开局，步步惊心抽丝剥茧，结尾细思极恐',
    sampleTitle: '《第13层监控盲区》',
    sampleIdea:
      '暴雨夜，法医沈砚收到一条来自“三分钟后的自己”的求救语音，而监控录像显示此刻站在他背后的同事，早在五年前就已失踪。',
    sampleLogline: '你以为的目击者，其实是唯一的共犯。',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const c1 = makeCharacter(
        'char_shenyan',
        '沈砚',
        'protagonist',
        '冷静敏锐的刑侦侧写师，严重失眠，习惯在暗处观察细节',
        '31-year-old Chinese man, sharp slender frame',
        'slightly messy dark hair, tired intense eyes, subtle dark circles, silver-rimmed glasses',
        'dark navy rain-soaked trench coat over wrinkled white dress shirt',
        'vintage mechanical stopwatch hanging from coat pocket',
        'cn_boss_deep',
        0.94,
        'whisper',
        441022,
      );
      const c2 = makeCharacter(
        'char_linxue',
        '林雪',
        'antagonist',
        '气质神秘的档案管理员，笑容温柔却令人脊背发凉',
        '27-year-old Chinese woman, poised motionless posture',
        'straight jet-black bob haircut, pale skin, unreadable calm gaze',
        'charcoal turtleneck sweater under grey wool coat',
        'brass antique key necklace',
        'cn_villain_female',
        0.92,
        'neutral',
        552190,
      );
      const c3 = makeCharacter(
        'char_laozhou',
        '老周警长',
        'supporting',
        '值班三十年的老刑警，在档案室门外核对失踪卷宗，满眼焦灼',
        '48-year-old mature Chinese man, broad steady build',
        'short graying dark hair, weathered serious features',
        'dark police uniform trench coat',
        'brass key ring and flashlight',
        'cn_middle_male',
        0.96,
        'neutral',
        571204,
      );
      const loc1 = makeLocation(
        'loc_monitor_room',
        '地下二层监控档案室',
        '深夜 · 冷青荧光灯闪烁',
        '密闭冷冽空间，十几块蓝色监控屏映出人影错觉',
        'dim underground CCTV surveillance room at midnight, flickering cyan monitor screens, rain shadows on frosted window, cold noir lighting',
      );
      const cleanIdea = idea.trim() || '三分钟后的神秘语音警告';
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '未来来电·死去之人的警告',
          durationSec: 5.2,
          shotSize: 'ECU',
          cameraMove: 'push_in',
          cameraAngle: 'over_shoulder',
          transitionIn: 'cut',
          characterIds: [c1.id, c3.id],
          locationId: loc1.id,
          visualDescriptionZh: `屏幕红光闪烁，沈砚贴耳听到自己未来的声音，门口老周在背景警觉张望（${cleanIdea.slice(0, 22)}）`,
          visualPromptEn:
            'close shot of detective listening intently to crimson glowing smartphone in dark CCTV room as older officer watches cautiously in background doorway',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '三分钟后你会亲手推开铁门——别回头，站在你身后的那个同事，五年前就已经死了。',
            emotion: 'whisper',
          },
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '监控屏反光·三人对峙试探',
          durationSec: 6.4,
          shotSize: 'MCU',
          cameraMove: 'pan_right',
          cameraAngle: 'group_ensemble',
          transitionIn: 'dissolve',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          visualDescriptionZh: '蓝色监控屏映出林雪悄无声息立在沈砚背后，老周手里举着旧档案盒站在侧门僵住',
          visualPromptEn:
            'over-the-shoulder ensemble shot in blue CCTV room, mysterious pale woman standing silently behind detective while older colleague holds file box at side doorway',
          dialogueLines: [
            makeTurn('line_1', c2, '沈队，这么晚还在翻五年前那桩失踪案？有些档案，拆了封就合不上了。', 'tender'),
            makeTurn('line_2', c3, '小沈你先出来！我刚查到当年现场唯一失踪的那名女法医，证件照和她一模一样……', 'shocked'),
          ],
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '骤然断电·怀表倒计时',
          durationSec: 5.0,
          shotSize: 'CU',
          cameraMove: 'handheld',
          cameraAngle: 'three_quarter',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '头顶灯管啪地熄灭，应急红灯映红走廊，沈砚一边不动声色按下怀表一边紧盯林雪动作',
          visualPromptEn:
            'red emergency lit corridor as detective presses vintage mechanical stopwatch eyeing cool mysterious woman in shadow',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '门外走廊明明有声控灯，可你从头到尾站在光圈外面，地面连一道影子都没有。',
            emotion: 'shocked',
          },
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '档案暗格·满墙监视照片',
          durationSec: 6.2,
          shotSize: 'MS',
          cameraMove: 'whip_zoom',
          cameraAngle: 'two_shot',
          transitionIn: 'flash_white',
          characterIds: [c2.id, c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '林雪推开铁皮档案柜，手电光扫过墙面贴满沈砚五年来的监控偷拍照',
          visualPromptEn:
            'flashlight beam revealing hidden wall covered with hundreds of surveillance photos of detective while mysterious woman smiles faintly beside him',
          dialogueLines: [
            makeTurn('line_1', c2, '你真的以为每天坐在十三楼看监控的人是你自己？回头看看镜子吧。', 'sarcastic'),
            makeTurn('line_2', c1, '这些照片的拍摄视角……分明是从我自己的工位后方拍出来的！', 'shocked'),
          ],
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '工牌显影·身份彻底颠覆',
          durationSec: 5.4,
          shotSize: 'CU',
          cameraMove: 'push_in',
          cameraAngle: 'dutch_angle',
          transitionIn: 'cut',
          characterIds: [c1.id, c3.id],
          locationId: loc1.id,
          visualDescriptionZh: '红光之下沈砚颤抖举起胸前工牌，泛黄钢印慢慢显露出另一重失踪者编号，老周在门口震惊失声',
          visualPromptEn:
            'dutch angle close-up of trembling detective staring at his ID badge under pulsing red light as stunned older officer watches from doorframe',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '工牌背面压着的档案号……这五年里真正活在监控盲区里的人，难道是我自己？！',
            emotion: 'angry',
          },
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '十三层电梯合拢·循环开启',
          durationSec: 5.2,
          shotSize: 'WS',
          cameraMove: 'pull_out',
          cameraAngle: 'back_view',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '空旷地下走廊尽头应急红灯明灭',
          visualDescriptionZh: '电梯显示屏跳到不存在的“13”，林雪站在轿厢内缓缓抬手按住关门键，老周冲向门缝却已太迟',
          visualPromptEn:
            'symmetrical dark corridor as elevator doors close with mysterious woman inside smiling softly while detective and older officer stand frozen outside',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '距离下一条三分钟求救录音发出，还剩最后十秒……欢迎回到第13层，沈队。',
            emotion: 'whisper',
          },
        }),
      ];

      return {
        scriptSummary: `【悬疑短剧《${title}》】沈砚、林雪、老周警长三人形成密闭档案室心理博弈，多轮对白层层剥开时间盲区与身份反转。`,
        characters: [c1, c2, c3],
        locations: [loc1],
        shots,
      };
    },
  },
  {
    id: 'romance',
    name: '甜宠都市情感',
    badge: '高互动强共鸣',
    recommendedAspect: '9:16',
    recommendedStyle: 'anime_film',
    description: '久别重逢/先婚后爱/职场反差萌，暖光特写与心动卡点台词',
    sampleTitle: '《失约的第七个春天》',
    sampleIdea:
      '插画师温乔在雨夜便利店躲雨时，递给她热咖啡的冷面新上司，腕上竟戴着她七年前丢失的那条褪色编织红绳。',
    sampleLogline: '所有的巧合，都是我蓄谋已久的重逢。',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const c1 = makeCharacter(
        'char_wenqiao',
        '温乔',
        'protagonist',
        '外柔内韧的自由插画师，微雨微光下格外灵动',
        '24-year-old Chinese woman, petite warm presence',
        'soft shoulder-length dark brown hair with wispy bangs, bright expressive amber eyes',
        'oversized cream knit cardigan over pleated midi skirt',
        'canvas tote bag with tiny cat enamel pin',
        'cn_sweet_female',
        1.0,
        'tender',
        661204,
      );
      const c2 = makeCharacter(
        'char_guyan',
        '顾言',
        'supporting',
        '表面高冷克制的设计总监，实则将旧日信物珍藏了七年',
        '28-year-old Chinese man, tall gentle silhouette',
        'clean dark hair slightly damp from rain, soft focused eyes, faint smile',
        'dark charcoal tailored shirt with rolled sleeves',
        'faded crimson braided bracelet around left wrist',
        'cn_warm_male',
        0.95,
        'tender',
        772318,
      );
      const c3 = makeCharacter(
        'char_shopkeeper',
        '林阿姨',
        'supporting',
        '守着街角便利店多年的热情老板娘，收银台后默不作声却看破一切的笑意',
        '46-year-old mature Chinese woman, warm kind posture',
        'soft wavy hair tied back gently, warm wrinkled smile, apron over knit sweater',
        'warm mustard knit apron over cream turtleneck',
        'ceramic mug warmer behind counter',
        'cn_middle_female',
        0.96,
        'tender',
        791102,
      );
      const loc1 = makeLocation(
        'loc_convenience_store',
        '雨夜街角便利店窗边',
        '黄昏转夜 · 暖橘灯影与玻璃雨滴',
        '潮湿街景与温暖室内形成强烈心动反差',
        'cozy corner convenience store window seat on a rainy evening, warm amber interior glow, raindrops sparkling on glass, soft street bokeh',
      );
      const cleanIdea = idea.trim() || '雨夜递咖啡时的意外重逢';
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '热咖啡递出·红绳震颤重逢',
          durationSec: 5.8,
          shotSize: 'CU',
          cameraMove: 'push_in',
          cameraAngle: 'group_ensemble',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '雨夜窗外撑伞匆匆走过的路人剪影',
          visualDescriptionZh: `男人递过热美式咖啡时袖口退开一寸，露出七年前那条褪色编织红绳，收银台后林阿姨含笑旁观（${cleanIdea.slice(0, 22)}）`,
          visualPromptEn:
            'warm convenience store moment as man hands coffee to stunned young woman showing faded red cord on wrist while smiling shopkeeper auntie watches quietly from counter',
          dialogueLines: [
            makeTurn('line_1', c1, '顾总监……这条褪了色的编织红绳，怎么会戴在你的右手腕上？', 'shocked'),
            makeTurn('line_2', c2, '七年前梅雨夜的末班车站台，有个姑娘抱着画筒慌张跑掉，把它落在了我掌心。', 'tender'),
          ],
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '玻璃雨夜·试探与憋屈斗嘴',
          durationSec: 5.8,
          shotSize: 'MCU',
          cameraMove: 'static',
          cameraAngle: 'over_shoulder',
          transitionIn: 'dissolve',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '窗外雨丝斜织，温乔抱紧帆布包耳尖发红，顾言靠在货架边垂眸忍笑',
          visualPromptEn:
            'over-the-shoulder romantic tension by rainy window as blushing young woman hugs canvas tote facing calm composed man',
          dialogueLines: [
            makeTurn('line_1', c1, '既然认出我了，那下午开会你干嘛当着全组人的面，连驳我三版插画初稿？', 'sad'),
            makeTurn('line_2', c2, '不把方案卡下来单独留你改稿，怎么给你留一盏伞，顺便请这杯无糖拿铁？', 'tender'),
          ],
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '收银台暖意·长辈无声助攻',
          durationSec: 4.8,
          shotSize: 'MS',
          cameraMove: 'pan_left',
          cameraAngle: 'group_ensemble',
          transitionIn: 'dissolve',
          characterIds: [c3.id, c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '林阿姨悄悄在袋子里多塞了两颗姜糖，温乔低头道谢，顾言顺手接过她沉甸甸的画筒',
          visualPromptEn:
            'middle-aged shopkeeper auntie handing warm paper bag with ginger candy across counter as man gently takes heavy art tube from blushing woman',
          dialogue: {
            speakerId: c3.id,
            speakerName: c3.name,
            text: '小姑娘外面雨凉，拿两颗红糖姜糖暖暖手，小伙子可要好好把人送回家啊！',
            emotion: 'tender',
          },
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '伞骨斜倾·七年旧画重现',
          durationSec: 6.4,
          shotSize: 'CU',
          cameraMove: 'push_in',
          cameraAngle: 'two_shot',
          transitionIn: 'dissolve',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          extrasDescription: '路灯雨雾下偶尔驶过的出租车尾灯柔焦',
          visualDescriptionZh: '顾言撑开黑伞偏向温乔，从风衣内袋取出折痕累累的泛黄铅笔速写——画里正是十七岁蹲在屋檐躲雨的她',
          visualPromptEn:
            'man holding black umbrella tilted over stunned woman revealing a worn folded pencil sketch of teenage girl under warm amber streetlamp rain',
          dialogueLines: [
            makeTurn('line_1', c2, '那年我连夜跑去美院只找到这张被雨淋湿的画稿，七年里每个春天我都在等你回头。', 'tender'),
            makeTurn('line_2', c1, '原来每年校庆匿名买走我画展压轴作品的那个人……一直都是你。', 'shocked'),
          ],
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '心跳定格·重新系紧红绳',
          durationSec: 5.2,
          shotSize: 'ECU',
          cameraMove: 'push_in',
          cameraAngle: 'three_quarter',
          transitionIn: 'dissolve',
          characterIds: [c2.id, c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '暖光晕开，温乔轻轻伸手触碰他腕间红绳，顾言反手温柔扣住她指尖',
          visualPromptEn:
            'romantic close-up as woman gently touches red braided cord on man wrist and he warmly holds her fingertips under glowing rain lights',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '欢迎回来，温乔。这第七个春天，再也别想从我伞下溜走了。',
            emotion: 'tender',
          },
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '并肩入夜·明日提案之约',
          durationSec: 4.8,
          shotSize: 'WS',
          cameraMove: 'pull_out',
          cameraAngle: 'back_view',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '街灯暖光拉长两人共撑一把伞的剪影，温乔踮脚笑着抢过画筒，步入亮着柔光的街角',
          visualPromptEn:
            'wide romantic back-view silhouette of couple sharing one black umbrella walking along glowing wet pavement under warm streetlamps',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '那明天早上交的新版插画方案……顾总监要是再敢挑刺，我就罚你请喝一整年热咖啡！',
            emotion: 'neutral',
          },
        }),
      ];

      return {
        scriptSummary: `【甜宠情感《${title}》】通过温乔、顾言与便利店林阿姨的自然群像互动，把“七年红绳伏笔”化作细腻拉扯的连续对手戏，节奏舒缓心动。`,
        characters: [c1, c2, c3],
        locations: [loc1],
        shots,
      };
    },
  },
  {
    id: 'xianxia',
    name: '国风仙侠漫剧',
    badge: '3D高燃特效',
    recommendedAspect: '9:16',
    recommendedStyle: 'donghua_3d',
    description: '宗门试炼/灵根觉醒/御剑护道，水墨剑气与华丽金光爆发',
    sampleTitle: '《断剑重铸：九霄问仙》',
    sampleIdea:
      '被剥夺剑骨逐出仙门的废柴少年陆离，在雷劫降临之际唤醒体内沉睡的太古星魂，一剑斩碎昔日叛徒的万丈金身。',
    sampleLogline: '凡骨亦可斩星辰，断剑重燃映九霄。',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const c1 = makeCharacter(
        'char_luli',
        '陆离',
        'protagonist',
        '坚毅孤傲的剑道少年，衣衫破损却脊梁笔直',
        '19-year-old Chinese young man, agile heroic build',
        'long ink-black hair tied high with silver band, fierce golden-glowing pupils',
        'tattered obsidian and crimson martial arts hanfu robes',
        'cracked ancient bronze sword glowing with molten gold runes',
        'cn_hero_young',
        0.98,
        'angry',
        882103,
      );
      const c2 = makeCharacter(
        'char_yunjue',
        '云绝',
        'antagonist',
        '高居云端的仙门天骄，白衣胜雪却傲慢冷酷',
        '23-year-old Chinese man, tall imperial posture',
        'silver-white long flowing hair, cold disdainful eyes',
        'immaculate white and azure brocade immortal robes',
        'floating jade spirit halo behind shoulders',
        'cn_rival_cold',
        1.02,
        'sarcastic',
        993412,
      );
      const c3 = makeCharacter(
        'char_elder_dao',
        '太虚长老',
        'supporting',
        '执掌试剑悬崖百年的白发宗门大长老，深谙太古剑典秘辛',
        '72-year-old elderly Chinese grandmaster, imposing serene posture',
        'long silver-white hair and flowing white beard, sharp glowing eyes',
        'celadon and gold embroidered immortal elder robes',
        'floating bronze judgment seal',
        'cn_elder_male',
        0.92,
        'shocked',
        995501,
      );
      const loc1 = makeLocation(
        'loc_sword_cliff',
        '九霄试剑悬崖',
        '雷云压顶 · 紫电金辉',
        '万丈云海翻涌，残剑插满绝壁，天地肃杀',
        'ancient immortal sword trial cliff above churning sea of clouds, purple thunder lightning, floating stone monoliths, epic scale',
      );
      const cleanIdea = idea.trim() || '断剑唤醒太古星魂的逆天时刻';
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '断剑悬崖·当众逼交剑令',
          durationSec: 5.8,
          shotSize: 'CU',
          cameraMove: 'whip_zoom',
          cameraAngle: 'group_ensemble',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '外门数十名弟子列阵崖边冷眼围观议论',
          visualDescriptionZh: `陆离单膝跪在碎裂青石上嘴角渗血，云绝凌空俯视逼交宗门令，太虚长老紧锁眉头静观其变（${cleanIdea.slice(0, 22)}）`,
          visualPromptEn:
            'young warrior kneeling defiantly on shattered thunder cliff while arrogant white-robed rival hovers above and silver-bearded elder watches solemnly among disciples',
          dialogueLines: [
            makeTurn('line_1', c2, '剑骨既已剥去，你不过一介废人，还不快把宗门玉令交出来滚下九霄崖？', 'sarcastic'),
            makeTurn('line_2', c1, '云绝，三年前你趁雷劫偷袭断我经脉——今日这笔血账，我连本带利向你讨回！', 'angry'),
          ],
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '古剑震鸣·星魂金纹苏醒',
          durationSec: 5.0,
          shotSize: 'ECU',
          cameraMove: 'push_in',
          cameraAngle: 'three_quarter',
          transitionIn: 'cut',
          characterIds: [c1.id, c3.id],
          locationId: loc1.id,
          visualDescriptionZh: '陆离掌中碎裂青铜古剑骤然长鸣，裂缝涌出熔岩星辉，高台上的太虚长老拂尘惊落',
          visualPromptEn:
            'close-up of cracked ancient bronze sword erupting with molten gold starlight runes as astonished white-bearded elder drops whisk in background',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '你以为夺走凡骨就能断我仙途？太古星魂蛰伏三年，等的正是今天这一声剑鸣！',
            emotion: 'whisper',
          },
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '万剑朝宗·众宗震骇',
          durationSec: 6.2,
          shotSize: 'EWS',
          cameraMove: 'pull_out',
          cameraAngle: 'group_ensemble',
          transitionIn: 'flash_white',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '数千柄残剑悬浮云海之上，观战弟子齐齐骇然退步跪倒',
          visualDescriptionZh: '绝壁数千残剑同时脱石悬空化作金色剑阵，云绝傲慢神色首次剧变，太虚长老失声惊呼',
          visualPromptEn:
            'epic wide shot of thousands of ancient swords swirling around hero above storm clouds while stunned rival recoils and elder raises arm in awe among kneeling disciples',
          dialogueLines: [
            makeTurn('line_1', c3, '绝壁剑冢沉寂八百年……万剑同时俯首朝宗，这是太古剑尊亲传的气象！', 'shocked'),
            makeTurn('line_2', c2, '绝不可能！区区杂役弟子怎能引动护山剑阵？！全给我压上去杀了他！', 'shocked'),
          ],
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '星瞳燃焰·青金剑龙出鞘',
          durationSec: 5.2,
          shotSize: 'CU',
          cameraMove: 'push_in',
          cameraAngle: 'low_angle',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '陆离黑发狂舞踏空而起，青金剑气凝成百丈巨龙直扑云绝',
          visualPromptEn:
            'heroic low-angle close-up of warrior rising through wind with glowing golden eyes and roaring azure-gold dragon sword aura behind',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '今日起，谁顺天道谁欺压弱者，不由你们高坐云端说了算——而是我手中这一剑！',
            emotion: 'angry',
          },
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '破阵碎玉·宗门改易',
          durationSec: 5.8,
          shotSize: 'MS',
          cameraMove: 'handheld',
          cameraAngle: 'over_shoulder',
          transitionIn: 'flash_white',
          characterIds: [c1.id, c2.id, c3.id],
          locationId: loc1.id,
          visualDescriptionZh: '金色剑芒劈散乌云，云绝护体玉环寸寸崩碎跌落尘埃，太虚长老长叹一声收起审判金印',
          visualPromptEn:
            'over-the-shoulder clash as golden sword wave shatters rival jade spirit halo into dust while elder slowly lowers judgment seal',
          dialogueLines: [
            makeTurn('line_1', c1, '记住这一剑的名字——九霄问仙！从今往后，你我恩怨两清！', 'angry'),
            makeTurn('line_2', c3, '胜负已定。九霄宗下一任首席剑子之位，老夫当众宣布归于陆离。', 'neutral'),
          ],
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '云端天门·上界召唤现世',
          durationSec: 5.0,
          shotSize: 'WS',
          cameraMove: 'pull_out',
          cameraAngle: 'back_view',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c3.id],
          locationId: loc1.id,
          extrasDescription: '残存弟子仰望撕裂云海的巨大古殿光门',
          visualDescriptionZh: '云海裂隙深处缓缓浮现千丈古殿天门，陆离按剑回眸看了一眼人间宗门，迈步踏入光柱',
          visualPromptEn:
            'back-view wide epic shot of young swordsman gazing toward colossal celestial palace gate descending through parted golden clouds as elder watches from cliff',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '下界的账算完了，但星魂里藏着的天界旧事……现在才刚刚要查个水落石出。',
            emotion: 'neutral',
          },
        }),
      ];

      return {
        scriptSummary: `【国风漫剧《${title}》】陆离、云绝、太虚长老三方张力配合外门群像，打造有层次的对峙交锋与万剑破局爽感。`,
        characters: [c1, c2, c3],
        locations: [loc1],
        shots,
      };
    },
  },
  {
    id: 'scifi',
    name: '赛博科幻微电影',
    badge: '横屏电影质感',
    recommendedAspect: '16:9',
    recommendedStyle: 'cinematic_realism',
    description: '16:9 宽银幕构图，AI觉醒/时空悖论/太空孤寂，好莱坞级视听语言',
    sampleTitle: '《零号意识协议》',
    sampleIdea:
      '深空空间站首席工程师苏航在维修休眠舱时，发现系统日志显示：全船唯一还活着的其实只有他一个——而刚才在通讯里指导他修复反应堆的指挥官，是一段已经循环了400年的数字残影。',
    sampleLogline: '当整座空间站只剩一段记忆，你选择唤醒现实还是留在梦里？',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const c1 = makeCharacter(
        'char_suhang',
        '苏航',
        'protagonist',
        '孤守深空站的工程师，眼神疲惫却执着寻找真相',
        '34-year-old Chinese man, lean resilient frame',
        'short dark hair with grey streaks, tired focused eyes, light stubble',
        'weathered orange-and-obsidian EVA flight jumpsuit with mission patches',
        'holographic wrist diagnostic terminal glowing amber',
        'cn_boss_deep',
        0.92,
        'neutral',
        112098,
      );
      const c2 = makeCharacter(
        'char_echo',
        '零号指挥官',
        'supporting',
        '全息投射出来的温和指挥官，声音始终保持冷静微笑',
        '36-year-old Chinese woman holographic projection, translucent cyan scanlines',
        'neat tied-back hair, calm compassionate eyes, faint digital glitch',
        'crisp dark slate space command uniform',
        'glowing blue holographic emitter halo',
        'cn_sweet_female',
        0.95,
        'tender',
        223019,
      );
      const loc1 = makeLocation(
        'loc_station_bridge',
        '深空09号空间站主控穹顶',
        '恒星背光面 · 冷青仪表与暖琥珀警报',
        '浩瀚星海映照玻璃穹顶，科技感与极度孤独交织',
        'deep space station observation bridge overlooking distant glowing nebula, curved glass dome, sleek dark metallic consoles with amber and cyan telemetry lights',
      );
      const cleanIdea = idea.trim() || '深空空间站400年数字残影真相';
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '深空穹顶·孤寂开篇',
          durationSec: 4.0,
          shotSize: 'EWS',
          cameraMove: 'push_in',
          transitionIn: 'fade_black',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: `浩瀚星云前，苏航独自浮在主控穹顶修复线路（${cleanIdea.slice(0, 26)}）`,
          visualPromptEn:
            'wide anamorphic cinema frame of lone astronaut engineer inside dark space station dome facing colossal glowing star nebula, amber console reflections',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '第146000天系统自检完成，早安，苏航。',
            emotion: 'tender',
          },
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '腕表警报·休眠舱全空',
          durationSec: 3.6,
          shotSize: 'ECU',
          cameraMove: 'static',
          transitionIn: 'cut',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '苏航腕部全息终端闪红，所有休眠舱生命体征读数全部显示“400年前已归零”',
          visualPromptEn:
            'macro shot of holographic wrist terminal projecting red warning telemetry reading ZERO VITAL SIGNS across cryo pods',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '不可能……昨天晚上我还和三号舱的陈工喝过茶！',
            emotion: 'shocked',
          },
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '玻璃幕墙·全息重影',
          durationSec: 3.6,
          shotSize: 'MCU',
          cameraMove: 'pan_left',
          transitionIn: 'cut',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '零号指挥官出现在他身侧，身体边缘却闪过一瞬失真的像素撕裂',
          visualPromptEn:
            'medium close-up of holographic female commander flickering with subtle cyan digital scanline glitch beside stunned engineer',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '别查下去了，苏航。知道真相只会让你更加孤独。',
            emotion: 'sad',
          },
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '拔出核心·真相显影',
          durationSec: 3.8,
          shotSize: 'MS',
          cameraMove: 'pull_out',
          transitionIn: 'flash_white',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '苏航咬牙拔下主控插槽，全船虚拟阳光瞬间熄灭，整座走廊只剩尘埃与白霜',
          visualPromptEn:
            'dramatic reveal as engineer pulls glowing data core, warm virtual lights shut off revealing cold frost-covered abandoned spacecraft bridge',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '整座飞船……四百年前就只剩我一个人了？',
            emotion: 'whisper',
          },
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '重启协议·微弱回应',
          durationSec: 3.8,
          shotSize: 'CU',
          cameraMove: 'push_in',
          transitionIn: 'dissolve',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '看着濒临冻结的舷窗，苏航将核心重新插回，轻声启动“归航记忆模式”',
          visualPromptEn:
            'emotional close-up of engineer gently inserting glowing amber memory core back into slot, faint warm smile amidst blue darkness',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '没关系。至少在抵达地球之前，请你继续陪着我。',
            emotion: 'tender',
          },
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '未知信号·地球近在咫尺',
          durationSec: 3.6,
          shotSize: 'EWS',
          cameraMove: 'pull_out',
          transitionIn: 'fade_black',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '飞船缓缓转向蔚蓝星球，然而雷达忽然收到一条来自地球表面的加密脉冲……',
          visualPromptEn:
            'cinematic wide shot of spacecraft gliding toward glowing blue Earth while amber radar screen flashes incoming unknown signal',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '警告：地球表面未检测到人类无线电信号。',
            emotion: 'neutral',
          },
        }),
      ];

      return {
        scriptSummary: `【科幻微电影《${title}》】采用好莱坞2.39:1宽银幕节奏，用冷青与暖琥珀视觉隐喻虚拟与现实，反转与结尾留白极具电影高级感。`,
        characters: [c1, c2],
        locations: [loc1],
        shots,
      };
    },
  },
  {
    id: 'custom',
    name: '自由创意 / 小说改编',
    badge: '百搭通用模板',
    recommendedAspect: '9:16',
    recommendedStyle: 'cinematic_realism',
    description: '粘贴小说片段或任意脑洞，智能拆解角色、场景与电影分镜',
    sampleTitle: '《深夜当铺的最后一位客人》',
    sampleIdea:
      '一家只在午夜营业的典当行，用人生最珍贵的记忆典当愿望。今晚推门而入的女孩，拿出了一张写着店主自己名字的旧车票。',
    sampleLogline: '你典当出去的不是记忆，而是重来一次的代价。',
    buildBlueprint: (title, idea, _targetDurationSec) => {
      const snippet = idea.trim() || '午夜推门而入的神秘访客与一张尘封车票';
      const c1 = makeCharacter(
        'char_host',
        '陈老板',
        'protagonist',
        '神秘沉稳的典当行掌柜，见过无数人心欲念',
        '35-year-old Chinese man, calm composed build',
        'neat dark hair, deep thoughtful eyes, wire-rimmed vintage glasses',
        'dark wool vest over rolled-sleeve linen shirt',
        'brass magnifying loupe on pocket chain',
        'cn_narrator_epic',
        0.95,
        'neutral',
        334011,
      );
      const c2 = makeCharacter(
        'char_guest',
        '神秘访客',
        'supporting',
        '带着秘密前来的来客，眼神藏着未曾说出口的往事',
        '25-year-old Chinese woman, slender silhouette',
        'windswept dark hair, earnest expressive eyes',
        'camel trench coat dusted with midnight rain',
        'yellowed vintage train ticket held tightly in hand',
        'cn_sweet_female',
        1.0,
        'sad',
        445902,
      );
      const loc1 = makeLocation(
        'loc_midnight_shop',
        '午夜古董典当行',
        '凌晨两点 · 琥珀台灯微光',
        '木质柜台与老式挂钟滴答作响，神秘而极具电影质感',
        'atmospheric vintage midnight pawnshop interior, warm amber desk lamp casting soft shadows on wooden counter, antique clocks and glass cabinets',
      );
      const shots: ShotItem[] = [
        buildShot({
          id: 'shot_01',
          index: 1,
          beat: 'hook',
          title: '铜铃作响·破题开场',
          durationSec: 3.4,
          shotSize: 'CU',
          cameraMove: 'push_in',
          transitionIn: 'fade_black',
          characterIds: [c2.id],
          locationId: loc1.id,
          visualDescriptionZh: `门楣铜铃清脆响起，来客颤抖着把信物放上柜台（${snippet.slice(0, 26)}）`,
          visualPromptEn:
            'cinematic close-up of antique brass shop bell ringing as mysterious visitor places an old yellowed ticket onto dark wooden counter under warm amber lamp',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '老板，我想典当一段记忆……换回到十年前的那天。',
            emotion: 'sad',
          },
        }),
        buildShot({
          id: 'shot_02',
          index: 2,
          beat: 'setup',
          title: '台灯审视·暗流涌动',
          durationSec: 3.4,
          shotSize: 'MCU',
          cameraMove: 'static',
          transitionIn: 'cut',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '陈老板戴上铜框放大镜俯身细看，神情向来波澜不惊的他手指突然微顿',
          visualPromptEn:
            'medium close-up of shopkeeper peering through brass loupe under warm desk lamp, sudden flicker of shock across his calm face',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '凡事都有代价。你确定要拿这张车票来换？',
            emotion: 'neutral',
          },
        }),
        buildShot({
          id: 'shot_03',
          index: 3,
          beat: 'escalation',
          title: '翻面真相·名字现身',
          durationSec: 3.2,
          shotSize: 'ECU',
          cameraMove: 'whip_zoom',
          transitionIn: 'cut',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '他将旧车票翻过背面，泛黄纸面上赫然写着他自己十年前的亲笔签名',
          visualPromptEn:
            'extreme close-up of old ticket flipped over revealing faded handwritten signature in warm golden spotlight',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '这上面的字迹……怎么会是我自己写的？',
            emotion: 'shocked',
          },
        }),
        buildShot({
          id: 'shot_04',
          index: 4,
          beat: 'twist',
          title: '挂钟倒转·时空交错',
          durationSec: 3.6,
          shotSize: 'WS',
          cameraMove: 'pull_out',
          transitionIn: 'flash_white',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '墙上所有古董挂钟同时逆向飞转，灯光闪动间露出另一个时空的窗口',
          visualPromptEn:
            'wide dramatic shot of antique pawnshop as dozens of wall clocks spin backward and golden dust swirls in air',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '因为十年前签下当票的人，正是未来的你自己。',
            emotion: 'whisper',
          },
        }),
        buildShot({
          id: 'shot_05',
          index: 5,
          beat: 'climax',
          title: '印章落下·决意改写',
          durationSec: 3.4,
          shotSize: 'CU',
          cameraMove: 'push_in',
          transitionIn: 'cut',
          characterIds: [c1.id],
          locationId: loc1.id,
          visualDescriptionZh: '陈老板深吸一口气，举起赤红火漆印章重重盖下：这笔交易，我接了！',
          visualPromptEn:
            'close-up of determined man stamping red wax seal firmly onto vintage ledger paper in dramatic amber light',
          dialogue: {
            speakerId: c1.id,
            speakerName: c1.name,
            text: '这笔交易我接了。这次，绝不留遗憾。',
            emotion: 'angry',
          },
        }),
        buildShot({
          id: 'shot_06',
          index: 6,
          beat: 'cliffhanger',
          title: '门外晨光·新局开启',
          durationSec: 3.2,
          shotSize: 'MS',
          cameraMove: 'pull_out',
          transitionIn: 'fade_black',
          characterIds: [c1.id, c2.id],
          locationId: loc1.id,
          visualDescriptionZh: '两人并肩推开木门，门外浮现的不再是雨夜，而是十年前清晨熟悉的站台',
          visualPromptEn:
            'silhouettes opening antique wooden door into bright golden morning mist of an old train platform',
          dialogue: {
            speakerId: c2.id,
            speakerName: c2.name,
            text: '列车还有三分钟进站……我们走吧。',
            emotion: 'tender',
          },
        }),
      ];

      return {
        scriptSummary: `【剧情短片《${title}》】结构紧凑完整，起承转合清晰，可直接使用或连接本地 llama-server 进行个性化扩展。`,
        characters: [c1, c2],
        locations: [loc1],
        shots,
      };
    },
  },
];

export function analyzeCommercialPacing(shots: ShotItem[]): PacingReport {
  if (shots.length === 0) {
    return {
      score: 0,
      totalDurationSec: 0,
      avgShotDurationSec: 0,
      checks: [
        { id: 'empty', label: '分镜完整度', passed: false, detail: '尚未生成分镜，请先立项或生成分镜' },
      ],
      tips: ['在灵感立项室点击「AI 导演生成剧本与视觉圣经」即可一键获得商业结构化分镜。'],
    };
  }

  const totalDurationSec = Number(shots.reduce((acc, s) => acc + s.durationSec, 0).toFixed(1));
  const avgShotDurationSec = Number((totalDurationSec / shots.length).toFixed(2));
  const firstShot = shots[0];
  const lastShot = shots[shots.length - 1];

  const hasFastHook = firstShot.beat === 'hook' && firstShot.durationSec <= 6.8;
  const hasTwistOrClimax = shots.some((s) => s.beat === 'twist' || s.beat === 'climax');
  const hasCliffhanger = lastShot.beat === 'cliffhanger' || shots.some((s) => s.beat === 'cliffhanger');
  const hasGoodCutRhythm = avgShotDurationSec >= 2.2 && avgShotDurationSec <= 9.0;
  const dialogueCount = shots.filter((s) =>
    getShotDialogueLines(s).some((l) => Boolean(l.text.trim())),
  ).length;
  const hasRichDialogue = dialogueCount / shots.length >= 0.6;

  const checks: PacingCheckItem[] = [
    {
      id: 'hook',
      label: '黄金开局冲突钩子',
      passed: hasFastHook,
      detail: hasFastHook
        ? `首镜 ${firstShot.durationSec.toFixed(1)}s 直奔冲突又从容铺开，完播抓人`
        : `建议首镜设为“3秒黄金钩子”且时长 ≤ 6.8s（当前 ${firstShot.durationSec.toFixed(1)}s）`,
    },
    {
      id: 'rhythm',
      label: '自然电影剪辑呼吸节奏',
      passed: hasGoodCutRhythm,
      detail: hasGoodCutRhythm
        ? `平均单镜 ${avgShotDurationSec}s，表演与对白呼吸自然`
        : `当前均镜 ${avgShotDurationSec}s，推荐区间 3.2s–8.5s`,
    },
    {
      id: 'twist',
      label: '中段反转 / 情绪爆发',
      passed: hasTwistOrClimax,
      detail: hasTwistOrClimax ? '包含明确高能反转或爽点爆发镜头' : '建议至少标注一个“高能反转”或“爽点爆发”镜头',
    },
    {
      id: 'cliffhanger',
      label: '结尾卡点留悬念',
      passed: hasCliffhanger,
      detail: hasCliffhanger ? '结尾已设置卡点悬念，利于导流追更' : '建议最后一镜设为“卡点留悬念”提升追剧率',
    },
    {
      id: 'dialogue',
      label: '台词信息密度',
      passed: hasRichDialogue,
      detail: `${dialogueCount}/${shots.length} 镜配有人声台词或旁白`,
    },
  ];

  const passedCount = checks.filter((c) => c.passed).length;
  const score = Math.round((passedCount / checks.length) * 100);
  const tips = checks.filter((c) => !c.passed).map((c) => c.detail);
  if (tips.length === 0) {
    tips.push('节奏与商业结构已达到爆款短剧标准，建议锁定角色定妆后批量生成分镜与配音。');
  }

  return {
    score,
    totalDurationSec,
    avgShotDurationSec,
    checks,
    tips,
  };
}
