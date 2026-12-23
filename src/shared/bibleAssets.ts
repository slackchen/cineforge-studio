import type {
  BibleAssetRef,
  BiblePlanItem,
  DramaProject,
  PropAsset,
} from './types';

const TITLE_SUFFIXES = [
  '长老',
  '宗主',
  '掌门',
  '师兄',
  '师姐',
  '师弟',
  '师妹',
  '真人',
  '仙君',
  '老祖',
  '大人',
];

function normalizeBibleKey(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_\-–—·・./\\:：]+/g, '')
    .replace(/^(char|character)/, '');
}

function bibleKeyVariants(value: string): Set<string> {
  const normalized = normalizeBibleKey(value);
  const variants = new Set<string>([normalized]);
  for (const suffix of TITLE_SUFFIXES) {
    if (normalized.endsWith(suffix) && normalized.length > suffix.length + 1) {
      variants.add(normalized.slice(0, -suffix.length));
    }
  }
  return variants;
}

/**
 * Matches file-manifest owners to editable project characters.
 * New H3 projects use stable ids; legacy CineForge projects often use char_* ids,
 * so Chinese names and common title suffixes are used as compatibility fallbacks.
 */
export function isBibleOwnerMatch(
  owner: { ownerId: string; ownerName: string },
  target: { id: string; name: string },
): boolean {
  const ownerKeys = [
    ...bibleKeyVariants(owner.ownerId),
    ...bibleKeyVariants(owner.ownerName),
  ];
  const targetKeys = [
    ...bibleKeyVariants(target.id),
    ...bibleKeyVariants(target.name),
  ];
  return ownerKeys.some((key) => key && targetKeys.includes(key));
}

export const isBibleCharacterMatch = isBibleOwnerMatch;
export const isBiblePropMatch = isBibleOwnerMatch;

function normalizeLocationId(id: string): string {
  return normalizeBibleKey(
    id
      .replace(/-(empty|default|awakened|state|plate)$/i, '')
      .replace(/-/g, '_'),
  );
}

export function isBibleLocationMatch(
  owner: { ownerId: string; ownerName: string },
  location: { id: string; name: string },
): boolean {
  const ownerIds = [normalizeLocationId(owner.ownerId), normalizeLocationId(owner.ownerName)];
  const locationIds = [normalizeLocationId(location.id), normalizeLocationId(location.name)];
  return ownerIds.some((key) => key && locationIds.includes(key));
}

function toAssetRef(item: BiblePlanItem, mediaPrefix: string): BibleAssetRef {
  const prefix = mediaPrefix.replace(/\/$/, '');
  return {
    id: item.id,
    kind: item.kind,
    label: item.label,
    path: prefix ? `${prefix}/${item.relPath}` : item.relPath,
    seed: item.seed,
    width: item.width,
    height: item.height,
    updatedAt: item.modifiedAt,
  };
}

function upsertAsset(list: BibleAssetRef[] | undefined, asset: BibleAssetRef): BibleAssetRef[] {
  const current = list ?? [];
  const index = current.findIndex((entry) => entry.id === asset.id);
  if (index === -1) return [...current, asset];
  const next = [...current];
  next[index] = asset;
  return next;
}

/**
 * Maps file-based Qwen bible slots into the standard CineForge project shape.
 * Media is addressed through a project-relative prefix; external media may use h3-media.
 */
export function applyBiblePlanToProject(
  project: DramaProject,
  items: BiblePlanItem[],
  mediaPrefix = 'h3-media',
): DramaProject {
  const ready = items.filter((item) => item.exists && item.sizeBytes && item.sizeBytes > 30_000);
  const assetById = new Map(ready.map((item) => [item.id, toAssetRef(item, mediaPrefix)]));

  const characters = project.characters.map((character) => {
    const owned = ready.filter(
      (item) => item.category === 'characters' && isBibleCharacterMatch(item, character),
    );
    if (!owned.length) return character;

    let bibleAssets = character.bibleAssets;
    let referenceImagePath = character.referenceImagePath;
    for (const item of owned) {
      const asset = assetById.get(item.id)!;
      bibleAssets = upsertAsset(bibleAssets, asset);
      if (item.kind === 'portrait') referenceImagePath = asset.path;
    }
    return { ...character, bibleAssets, referenceImagePath };
  });

  const locations = project.locations.map((location) => {
    const owned = ready.filter(
      (item) => item.category === 'scenes' && isBibleLocationMatch(item, location),
    );
    if (!owned.length) return location;

    let bibleAssets = location.bibleAssets;
    let referenceImagePath = location.referenceImagePath;
    for (const item of owned) {
      const asset = assetById.get(item.id)!;
      bibleAssets = upsertAsset(bibleAssets, asset);
      if (item.kind === 'scene_state' && /empty|default|plate/i.test(item.id)) {
        referenceImagePath = asset.path;
      }
    }
    if (!referenceImagePath) {
      const first = owned.find((item) => item.kind === 'scene_state');
      if (first) {
        referenceImagePath = mediaPrefix ? `${mediaPrefix}/${first.relPath}` : first.relPath;
      }
    }
    return { ...location, bibleAssets, referenceImagePath };
  });

  const propMap = new Map<string, PropAsset>();
  const propIdentity = new Map<string, string>();
  for (const prop of project.props ?? []) {
    propMap.set(prop.id, prop);
    for (const key of [...bibleKeyVariants(prop.id), ...bibleKeyVariants(prop.name)]) {
      if (key && !propIdentity.has(key)) propIdentity.set(key, prop.id);
    }
  }

  for (const item of ready.filter((entry) => entry.category === 'props')) {
    const asset = assetById.get(item.id)!;
    const identityKeys = [
      ...bibleKeyVariants(item.ownerId),
      ...bibleKeyVariants(item.ownerName),
    ];
    const existingId =
      propMap.has(item.ownerId)
        ? item.ownerId
        : identityKeys.map((key) => propIdentity.get(key)).find(Boolean);
    const existing = existingId ? propMap.get(existingId) : undefined;
    const propId = existing?.id ?? item.ownerId;
    const prop: PropAsset = existing ?? {
      id: propId,
      name: item.ownerName,
    };
    const nextProp: PropAsset = {
      ...prop,
      id: propId,
      name: item.ownerName || prop.name,
      referenceImagePath: prop.referenceImagePath ?? asset.path,
      bibleAssets: upsertAsset(prop.bibleAssets, asset),
    };
    propMap.set(propId, nextProp);
    for (const key of identityKeys) {
      if (key) propIdentity.set(key, propId);
    }
  }

  return {
    ...project,
    characters,
    locations,
    props: [...propMap.values()],
  };
}
