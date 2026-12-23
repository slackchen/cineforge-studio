import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock3,
  FolderOpen,
  Images,
  Loader2,
  RefreshCw,
  Square,
  Trash2,
  Wand2,
  Video,
} from 'lucide-react';
import {
  isBibleCharacterMatch,
  isBibleLocationMatch,
  isBiblePropMatch,
} from '../../shared/bibleAssets';
import type {
  BibleCategory,
  BiblePlan,
  BiblePlanItem,
  CharacterAsset,
  DramaProject,
  LocationAsset,
  PipelineAsset,
  PipelineShotStatus,
  PipelineSnapshot,
  PropAsset,
} from '../../shared/types';
import { ImageLightbox, type ImagePreviewState } from './ImageLightbox';

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatElapsed(sec?: number): string {
  if (!sec || sec <= 0) return '';
  return sec < 60 ? `${sec.toFixed(0)}s` : `${Math.floor(sec / 60)}m${Math.round(sec % 60)}s`;
}

export function usePipelineSnapshot(
  productionDir?: string | null,
  pollMs = 15000,
  enabled = true,
) {
  const [snapshot, setSnapshot] = useState<PipelineSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!productionDir) return;
    setLoading(true);
    try {
      const next = await window.cineforge.getPipelineSnapshot(productionDir);
      setSnapshot(next.available ? next : null);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取本地制作管线失败');
    } finally {
      setLoading(false);
    }
  }, [productionDir]);

  useEffect(() => {
    if (!enabled || !productionDir) {
      setSnapshot(null);
      return;
    }
    void refresh();
    const timer = setInterval(() => void refresh(), pollMs);
    return () => clearInterval(timer);
  }, [refresh, pollMs, enabled, productionDir]);

  return { snapshot, error, loading, refresh };
}

function PanelShell({
  title,
  hint,
  snapshot,
  loading,
  onRefresh,
  projectId,
  children,
  defaultOpen = true,
}: {
  title: string;
  hint: string;
  snapshot: PipelineSnapshot | null;
  loading: boolean;
  onRefresh: () => void;
  projectId?: string;
  children: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (!snapshot) return null;
  return (
    <section
      className="card pipeline-shell"
      style={{ margin: '12px 0 16px', padding: 0, overflow: 'hidden' }}
    >
      <div
        className="pipeline-shell-header"
        role="button"
        tabIndex={0}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setOpen((value) => !value);
          }
        }}
      >
        <div>
          <strong style={{ fontSize: 13.5, color: '#f1d47a' }}>
            <span className="pipeline-shell-chevron">{open ? '▾' : '▸'}</span> {title}
          </strong>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>{hint}</div>
        </div>
        <div className="pipeline-shell-actions" onClick={(e) => e.stopPropagation()}>
          <button type="button" className="btn btn-sm" onClick={onRefresh} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'spin' : ''} /> 刷新
          </button>
          {projectId && (
            <button
              type="button"
              className="btn btn-sm"
              title="在资源管理器中打开当前工程；所有设定、镜头、声音和媒体入口都在这个工程目录内"
              onClick={() => void window.cineforge.openProjectDirectory(projectId)}
            >
              <FolderOpen size={12} /> 工程目录
            </button>
          )}
        </div>
      </div>
      {open && <div className="pipeline-shell-body">{children}</div>}
    </section>
  );
}

function AssetTile({ asset, compact = false }: { asset: PipelineAsset; compact?: boolean }) {
  const mediaHeight = compact ? 168 : 220;
  const [preview, setPreview] = useState<ImagePreviewState | null>(null);
  const isImage =
    asset.kind !== 'video' && asset.kind !== 'audio' && asset.kind !== 'subtitle' && Boolean(asset.url);

  return (
    <figure
      style={{
        margin: 0,
        width: compact ? 142 : 176,
        flex: `0 0 ${compact ? 142 : 176}px`,
        background: 'rgba(255,255,255,.045)',
        border: '1px solid rgba(255,255,255,.08)',
        borderRadius: 11,
        overflow: 'hidden',
      }}
    >
      <button
        type="button"
        onClick={() => {
          if (isImage && asset.url) {
            setPreview({ src: asset.url, title: asset.label, filePath: asset.absPath });
          } else {
            void window.cineforge.openPathInShell(asset.absPath);
          }
        }}
        title={isImage ? `点击预览：${asset.label}` : `在资源管理器中打开：${asset.absPath}`}
        style={{ display: 'block', width: '100%', padding: 0, border: 0, background: '#08090d', cursor: 'pointer' }}
      >
        {isImage && (
          <img
            src={asset.url}
            alt={asset.label}
            loading="lazy"
            style={{ width: '100%', height: mediaHeight, objectFit: 'cover', display: 'block' }}
          />
        )}
        {asset.kind === 'video' && asset.url && (
          <video src={asset.url} controls preload="metadata" style={{ width: '100%', height: mediaHeight, objectFit: 'contain', background: '#000' }} />
        )}
        {asset.kind === 'audio' && (
          <div style={{ height: mediaHeight, display: 'grid', placeItems: 'center', padding: 10 }}>
            <audio src={asset.url} controls preload="none" style={{ width: '100%' }} />
          </div>
        )}
        {asset.kind === 'subtitle' && (
          <div style={{ height: mediaHeight, display: 'grid', placeItems: 'center', color: '#d8c27a', fontSize: 12 }}>
            字幕文件
          </div>
        )}
      </button>
      <figcaption style={{ padding: '7px 8px 8px', minWidth: 0 }}>
        <div style={{ fontSize: 11.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={asset.label}>
          {asset.label}
        </div>
        <div style={{ fontSize: 10, color: '#858b9c', marginTop: 3 }}>{formatBytes(asset.sizeBytes)}</div>
      </figcaption>
      <ImageLightbox image={preview} onClose={() => setPreview(null)} />
    </figure>
  );
}

function AssetRow({ title, assets, compact }: { title: string; assets: PipelineAsset[]; compact?: boolean }) {
  if (!assets.length) return null;
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ fontSize: 12, color: '#c8cdda', margin: '0 0 8px', fontWeight: 650 }}>
        {title} <span style={{ color: '#777e91', fontWeight: 400 }}>{assets.length}</span>
      </div>
      <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 8 }}>
        {assets.map((asset) => (
          <AssetTile key={asset.id} asset={asset} compact={compact} />
        ))}
      </div>
    </div>
  );
}

const BIBLE_KIND_SHORT: Record<string, string> = {
  portrait: '肖像',
  turnaround: '三视图',
  expression_sheet: '表情',
  costume_detail: '服化',
  prop_view: '道具',
  scene_state: '场景',
  other: '设定',
};

function BibleSlotCard({
  item,
  busy,
  globalBusy = false,
  onGenerate,
}: {
  item: BiblePlanItem;
  busy: boolean;
  globalBusy?: boolean;
  onGenerate: (item: BiblePlanItem) => void;
}) {
  const actionDisabled = busy || globalBusy;
  const [preview, setPreview] = useState<ImagePreviewState | null>(null);
  const canPreview = Boolean(item.exists && item.url);
  return (
    <article
      style={{
        background: 'rgba(255,255,255,.045)',
        border: '1px solid rgba(255,255,255,.08)',
        borderRadius: 11,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <button
        type="button"
        onClick={() => {
          if (canPreview && item.url) {
            setPreview({ src: item.url, title: item.label, filePath: item.absPath });
          } else if (item.exists) {
            void window.cineforge.openPathInShell(item.absPath);
          }
        }}
        title={canPreview ? `点击预览：${item.label}` : item.exists ? `打开文件：${item.absPath}` : '文件尚未生成'}
        style={{
          display: 'block',
          width: '100%',
          height: 188,
          padding: 0,
          border: 0,
          background: '#08090d',
          cursor: item.exists ? 'pointer' : 'default',
        }}
      >
        {item.url ? (
          <img
            src={item.url}
            alt={item.label}
            loading="lazy"
            style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          />
        ) : (
          <div
            style={{
              height: '100%',
              display: 'grid',
              placeItems: 'center',
              color: '#697083',
              fontSize: 12,
              background:
                'repeating-linear-gradient(135deg, rgba(255,255,255,.025) 0 10px, transparent 10px 20px)',
            }}
          >
            未生成 · {item.width}×{item.height}
          </div>
        )}
      </button>
      <div style={{ padding: '8px 9px 9px', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
          <span className="pill-badge" style={{ fontSize: 10, padding: '2px 6px' }}>
            {BIBLE_KIND_SHORT[item.kind] ?? '设定'}
          </span>
          {item.exists ? (
            <CheckCircle2 size={12} color="#79d6a3" />
          ) : (
            <Clock3 size={12} color="#858b9c" />
          )}
          <span
            style={{
              fontSize: 11.5,
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
            title={item.label}
          >
            {item.label}
          </span>
        </div>
        <div style={{ fontSize: 10, color: '#777e91', marginBottom: 8 }}>
          {item.seed ? `seed ${item.seed}` : '确定性 seed'} · {item.width}×{item.height}
        </div>
        <button
          type="button"
          className={`btn btn-sm ${item.exists ? 'btn-ghost' : 'btn-amber'}`}
          disabled={actionDisabled}
          title={
            item.exists
              ? '按固定 seed 重新生成；旧图会先备份，且需要确认后才会执行'
              : '仅生成当前槽位，不影响其他设定图'
          }
          onClick={() => onGenerate(item)}
          style={{ width: '100%', justifyContent: 'center' }}
        >
          {busy ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
          {busy ? '生成中…' : globalBusy ? '等待当前任务…' : item.exists ? '重绘这一项' : '生成这一项'}
        </button>
      </div>
      <ImageLightbox image={preview} onClose={() => setPreview(null)} />
    </article>
  );
}

function BibleGroup({
  title,
  items,
  busyId,
  globalBusy = false,
  onGenerate,
  onRemoveGroup,
}: {
  title: string;
  items: BiblePlanItem[];
  busyId: string | null;
  globalBusy?: boolean;
  onGenerate: (item: BiblePlanItem) => void;
  onRemoveGroup?: () => void;
}) {
  if (!items.length) return null;
  const removing = busyId?.startsWith('remove:') ?? false;
  return (
    <section style={{ marginBottom: 18 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          fontSize: 12.5,
          fontWeight: 700,
          color: '#e7d487',
          margin: '0 0 9px',
        }}
      >
        <span>
          {title}
          <span style={{ color: '#777e91', fontWeight: 400, marginLeft: 7 }}>{items.length}</span>
        </span>
        {onRemoveGroup && (
          <button
            type="button"
            className="btn btn-sm btn-ghost btn-danger"
            disabled={globalBusy}
            onClick={onRemoveGroup}
            title="移除清单记录；已有图片会归档到 bible-local/removed"
            style={{ padding: '3px 8px' }}
          >
            <Trash2 size={11} /> {removing ? '清理中…' : '清理分组'}
          </button>
        )}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))',
          gap: 10,
        }}
      >
        {items.map((item) => (
          <BibleSlotCard
            key={item.id}
            item={item}
            busy={busyId === item.id || busyId === `all:${item.category}`}
            globalBusy={globalBusy}
            onGenerate={onGenerate}
          />
        ))}
      </div>
    </section>
  );
}

interface BibleOwnerGroup {
  ownerId: string;
  ownerName: string;
  items: BiblePlanItem[];
}

export interface BibleStudioController {
  productionDir: string;
  projectId?: string;
  plan: BiblePlan | null;
  loading: boolean;
  busyTarget: string | null;
  activeTaskId: string | null;
  cancelling: boolean;
  steps: number;
  log: string;
  error: string | null;
  setSteps: (steps: number) => void;
  refreshPlan: () => Promise<void>;
  cancelGeneration: () => Promise<void>;
  removeOwnerGroup: (args: {
    category: BibleCategory;
    ownerId: string;
    ownerName: string;
    itemCount: number;
    skipConfirm?: boolean;
  }) => Promise<{ removedCount: number; cancelled?: boolean } | void>;
  runGeneration: (args: {
    target?: 'all' | 'characters' | 'sheets' | 'portraits' | 'props' | 'scenes';
    onlyId?: string;
    ownerId?: string;
    characterId?: string;
    locationId?: string;
    force?: boolean;
    syncReferencePortrait?: boolean;
    generatePortraitFromReference?: boolean;
    varySeed?: boolean;
    busyKey: string;
    confirmText?: string;
  }) => Promise<{ cancelled?: boolean } | void>;
  syncToProject: () => Promise<void>;
  characterItems: (character: Pick<CharacterAsset, 'id' | 'name'>) => BiblePlanItem[];
  locationItems: (location: Pick<LocationAsset, 'id' | 'name'>) => BiblePlanItem[];
  propItemsFor: (prop: Pick<PropAsset, 'id' | 'name'>) => BiblePlanItem[];
  unmatchedCharacterGroups: BibleOwnerGroup[];
  unmatchedLocationGroups: BibleOwnerGroup[];
  unmatchedPropGroups: BibleOwnerGroup[];
  propGroups: BibleOwnerGroup[];
  missingCount: number;
}

export function useBibleStudio({
  productionDir,
  projectId,
  characters = [],
  locations = [],
  props = [],
  onProjectChanged,
  onBeforeSync,
}: {
  productionDir?: string | null;
  projectId?: string;
  characters?: Pick<CharacterAsset, 'id' | 'name'>[];
  locations?: Pick<LocationAsset, 'id' | 'name'>[];
  props?: Pick<PropAsset, 'id' | 'name'>[];
  onProjectChanged?: (project: DramaProject) => Promise<void> | void;
  onBeforeSync?: () => Promise<void> | void;
}): BibleStudioController | null {
  const { refresh: refreshSnapshot } = usePipelineSnapshot(productionDir, 15000, false);
  const [plan, setPlan] = useState<BiblePlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [steps, setSteps] = useState(25);
  const [log, setLog] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const activeTaskIdRef = useRef<string | null>(null);

  const refreshPlan = useCallback(async () => {
    if (!productionDir) return;
    setLoading(true);
    try {
      const next = await window.cineforge.getBiblePlan(productionDir);
      setPlan(next.available ? next : null);
      setError(next.available ? null : '未找到 bible-manifest.json，无法使用站内美术设定台。');
      setSteps(next.defaults?.steps ?? 25);
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取美术设定清单失败');
    } finally {
      setLoading(false);
    }
  }, [productionDir]);

  useEffect(() => {
    setPlan(null);
    setError(null);
    if (productionDir) void refreshPlan();
  }, [productionDir, refreshPlan]);

  useEffect(
    () =>
      window.cineforge.onTaskProgress((event) => {
        if (event.category !== 'bible') return;
        if (event.done) {
          activeTaskIdRef.current = null;
          setActiveTaskId(null);
          setCancelling(false);
        } else {
          activeTaskIdRef.current = event.taskId;
          setActiveTaskId(event.taskId);
        }
        setLog(event.message);
        if (event.done && event.error) setError(event.error);
      }),
    [],
  );

  const runGeneration = useCallback(async (args: {
    target?: 'all' | 'characters' | 'sheets' | 'portraits' | 'props' | 'scenes';
    onlyId?: string;
    ownerId?: string;
    characterId?: string;
    locationId?: string;
    force?: boolean;
    syncReferencePortrait?: boolean;
    generatePortraitFromReference?: boolean;
    varySeed?: boolean;
    busyKey: string;
    confirmText?: string;
  }) => {
    if (!productionDir) return;
    if (args.confirmText && !window.confirm(args.confirmText)) return;
    await onBeforeSync?.();
    setBusyTarget(args.busyKey);
    setError(null);
    setCancelling(false);
    setLog('提交本地 Qwen 任务…');
    try {
      const result = await window.cineforge.generateBibleAssets({
        productionDir,
        projectId,
        target: args.target,
        onlyId: args.onlyId,
        ownerId: args.ownerId,
        characterId: args.characterId,
        locationId: args.locationId,
        force: args.force,
        syncReferencePortrait: args.syncReferencePortrait,
        generatePortraitFromReference: args.generatePortraitFromReference,
        varySeed: args.varySeed,
        steps,
      });
      if (result.plan) setPlan(result.plan);
      if (projectId && result.plan) {
        await onBeforeSync?.();
        const synced = await window.cineforge.syncBiblePlanToProject(projectId, productionDir);
        await onProjectChanged?.(synced);
      }
      await refreshSnapshot();
      if (result.cancelled) {
        setLog('已取消；已生成的图片会保留并同步。');
        return { cancelled: true };
      }
      setLog('完成并已同步到当前 CineForge 工程。');
    } catch (err) {
      if (err instanceof Error && /cancel|abort|取消/i.test(err.message)) {
        setLog('任务已取消。');
        return { cancelled: true };
      }
      setError(err instanceof Error ? err.message : 'Qwen 美术生成失败');
    } finally {
      setBusyTarget(null);
      setCancelling(false);
      activeTaskIdRef.current = null;
      setActiveTaskId(null);
    }
  }, [onBeforeSync, onProjectChanged, productionDir, projectId, refreshSnapshot, steps]);

  const cancelGeneration = useCallback(async () => {
    const taskId = activeTaskIdRef.current;
    if (!taskId) return;
    setCancelling(true);
    setLog('正在停止当前 Qwen 生成，已完成的图片会保留…');
    await window.cineforge.cancelActiveTask(taskId);
  }, []);

  const removeOwnerGroup = useCallback(
    async ({
      category,
      ownerId,
      ownerName,
      itemCount,
      skipConfirm = false,
    }: {
      category: BibleCategory;
      ownerId: string;
      ownerName: string;
      itemCount: number;
      skipConfirm?: boolean;
    }) => {
      if (!productionDir) return;
      const categoryLabel = category === 'characters' ? '角色' : category === 'scenes' ? '场景' : '道具';
      if (
        !skipConfirm &&
        !window.confirm(
          `确定清理未匹配${categoryLabel}「${ownerName}」的 ${itemCount} 个美术槽位吗？\n\n` +
            '清单记录会移除；已生成的图片会移动到 bible-local/removed 备份目录，不会永久删除。',
        )
      ) {
        return { cancelled: true, removedCount: 0 };
      }

      const busyKey = `remove:${category}:${ownerId}`;
      setBusyTarget(busyKey);
      setError(null);
      setLog(`正在清理${categoryLabel}「${ownerName}」的美术记录…`);
      try {
        const result = await window.cineforge.removeBibleOwner({
          productionDir,
          category,
          ownerId,
          archiveFiles: true,
        });
        setPlan(result.plan);
        if (projectId) {
          await onBeforeSync?.();
          const synced = await window.cineforge.syncBiblePlanToProject(projectId, productionDir);
          await onProjectChanged?.(synced);
        }
        setLog(
          `已清理 ${result.removedItemIds.length} 个槽位，归档 ${result.archivedFiles.length} 张图片。`,
        );
        return { removedCount: result.removedItemIds.length };
      } catch (err) {
        const message = err instanceof Error ? err.message : '清理美术分组失败';
        setError(message);
        throw err;
      } finally {
        setBusyTarget(null);
      }
    },
    [onBeforeSync, onProjectChanged, productionDir, projectId],
  );

  const syncToProject = useCallback(async () => {
    if (!productionDir || !projectId) return;
    await onBeforeSync?.();
    const synced = await window.cineforge.syncBiblePlanToProject(projectId, productionDir);
    await onProjectChanged?.(synced);
    setLog('现有美术文件已同步到工程数据。');
  }, [onBeforeSync, onProjectChanged, productionDir, projectId]);

  const items = plan?.items ?? [];
  const characterItems = useCallback(
    (character: Pick<CharacterAsset, 'id' | 'name'>) =>
      items.filter(
        (item) => item.category === 'characters' && isBibleCharacterMatch(item, character),
      ),
    [items],
  );

  const locationItems = useCallback(
    (location: Pick<LocationAsset, 'id' | 'name'>) =>
      items.filter(
        (item) => item.category === 'scenes' && isBibleLocationMatch(item, location),
      ),
    [items],
  );

  const propItemsFor = useCallback(
    (prop: Pick<PropAsset, 'id' | 'name'>) =>
      items.filter((item) => item.category === 'props' && isBiblePropMatch(item, prop)),
    [items],
  );

  const groupByOwner = useCallback(
    (category: BiblePlanItem['category']): BibleOwnerGroup[] => {
      const groups = new Map<string, BibleOwnerGroup>();
      for (const item of items.filter((entry) => entry.category === category)) {
        const group = groups.get(item.ownerId) ?? {
          ownerId: item.ownerId,
          ownerName: item.ownerName,
          items: [],
        };
        group.items.push(item);
        groups.set(item.ownerId, group);
      }
      return [...groups.values()];
    },
    [items],
  );

  const unmatchedCharacterGroups = useMemo(
    () =>
      groupByOwner('characters').filter(
        (group) =>
          !characters.some((character) =>
            group.items.some((item) => isBibleCharacterMatch(item, character)),
          ),
      ),
    [characters, groupByOwner],
  );

  const unmatchedLocationGroups = useMemo(
    () =>
      groupByOwner('scenes').filter(
        (group) =>
          !locations.some((location) =>
            group.items.some((item) => isBibleLocationMatch(item, location)),
          ),
      ),
    [groupByOwner, locations],
  );

  const propGroups = useMemo(() => groupByOwner('props'), [groupByOwner]);

  const unmatchedPropGroups = useMemo(
    () =>
      propGroups.filter(
        (group) =>
          !props.some((prop) =>
            group.items.some((item) => isBiblePropMatch(item, prop)),
          ),
      ),
    [propGroups, props],
  );

  if (!productionDir) return null;

  return {
    productionDir,
    projectId,
    plan,
    loading,
    busyTarget,
    activeTaskId,
    cancelling,
    steps,
    log,
    error,
    setSteps,
    refreshPlan,
    cancelGeneration,
    removeOwnerGroup,
    runGeneration,
    syncToProject,
    characterItems,
    locationItems,
    propItemsFor,
    unmatchedCharacterGroups,
    unmatchedLocationGroups,
    unmatchedPropGroups,
    propGroups,
    missingCount: plan?.counts.missing ?? 0,
  };
}

export function BibleOwnerSlotGrid({
  controller,
  items,
  title = 'Qwen 专业设定槽位',
  hint,
}: {
  controller: BibleStudioController | null;
  items: BiblePlanItem[];
  title?: string;
  hint?: string;
}) {
  if (!controller || !items.length) return null;
  return (
    <section style={{ gridColumn: '1 / -1', marginBottom: 4 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          margin: '2px 0 8px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: 12, fontWeight: 700, color: '#e7d487' }}>
          {title}
          <span style={{ color: '#777e91', fontWeight: 400, marginLeft: 7 }}>{items.length}</span>
        </div>
        {hint && <div style={{ fontSize: 10.5, color: '#777e91' }}>{hint}</div>}
      </div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(168px, 1fr))',
          gap: 9,
        }}
      >
        {items.map((item) => (
          <BibleSlotCard
            key={item.id}
            item={item}
            busy={controller.busyTarget === item.id}
            globalBusy={Boolean(controller.busyTarget)}
            onGenerate={(next) =>
              void controller.runGeneration({
                onlyId: next.id,
                force: next.exists,
                varySeed: next.exists,
                busyKey: next.id,
                confirmText: next.exists
                  ? `将重新生成「${next.label}」并使用新的变体种子，旧图会先备份。确定继续？`
                  : undefined,
              })
            }
          />
        ))}
      </div>
    </section>
  );
}

export function BibleCharacterSlotGrid({
  controller,
  character,
}: {
  controller: BibleStudioController | null;
  character: Pick<CharacterAsset, 'id' | 'name'>;
}) {
  if (!controller) return null;
  return (
    <BibleOwnerSlotGrid
      controller={controller}
      items={controller.characterItems(character)}
      hint="肖像 / 三视图 / 表情 / 服化按固定 seed 管理，道具在独立道具库"
    />
  );
}

export function BibleLocationSlotGrid({
  controller,
  location,
}: {
  controller: BibleStudioController | null;
  location: Pick<LocationAsset, 'id' | 'name'>;
}) {
  if (!controller) return null;
  return (
    <BibleOwnerSlotGrid
      controller={controller}
      items={controller.locationItems(location)}
      title="Qwen 场景状态槽位"
      hint="空镜、觉醒态、关键剧情状态分槽管理"
    />
  );
}

export function BiblePropSlotGrid({
  controller,
  prop,
}: {
  controller: BibleStudioController | null;
  prop: Pick<PropAsset, 'id' | 'name'>;
}) {
  if (!controller) return null;
  return (
    <BibleOwnerSlotGrid
      controller={controller}
      items={controller.propItemsFor(prop)}
      title="Qwen 独立道具槽位"
      hint="道具与角色分离，避免武器/配饰污染角色三视图"
    />
  );
}

export function BiblePipelinePanel({
  controller,
}: {
  controller: BibleStudioController | null;
}) {
  if (!controller) return null;
  const {
    projectId,
    plan,
    loading,
    busyTarget,
    activeTaskId,
    cancelling,
    steps,
    log,
    error,
    setSteps,
    refreshPlan,
    cancelGeneration,
    removeOwnerGroup,
    runGeneration,
    syncToProject,
    unmatchedCharacterGroups,
    unmatchedLocationGroups,
    unmatchedPropGroups,
    missingCount,
  } = controller;

  const items = plan?.items ?? [];
  const missingFor = (predicate: (item: BiblePlanItem) => boolean) =>
    items.filter((item) => !item.exists && predicate(item)).length;
  const missingCharacters = missingFor((item) => item.category === 'characters');
  const missingSheets = missingFor(
    (item) => item.category === 'characters' && item.kind !== 'portrait',
  );
  const missingProps = missingFor((item) => item.category === 'props');
  const missingScenes = missingFor((item) => item.category === 'scenes');
  const batchDisabled = Boolean(busyTarget) || !plan;
  const confirmBatch = (label: string, count: number) =>
    count > 0
      ? `将提交 ${count} 个缺失的${label}生成任务；已有图片会自动跳过，不会覆盖。确定继续？`
      : undefined;
  const removeGroup = (
    category: BiblePlanItem['category'],
    group: BibleOwnerGroup,
  ) =>
    void removeOwnerGroup({
      category,
      ownerId: group.ownerId,
      ownerName: group.ownerName,
      itemCount: group.items.length,
    });

  return (
    <details open className="card" style={{ margin: '12px 0 16px', padding: 0, overflow: 'hidden' }}>
      <summary
        style={{
          cursor: 'pointer',
          listStyle: 'none',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          padding: '12px 14px',
          borderBottom: '1px solid rgba(255,255,255,.08)',
        }}
      >
        <div>
          <strong style={{ fontSize: 13.5, color: '#f1d47a' }}>Qwen 专业美术设定台</strong>
          <div style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 3 }}>
            角色、场景和道具槽位已合并到下方对应卡片；这里保留批量任务、同步和未匹配项提示。
            {plan ? ` 美术槽位 ${plan.counts.ready}/${plan.counts.total}` : ''}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }} onClick={(e) => e.preventDefault()}>
          <label style={{ fontSize: 11, color: '#9ca3b5', display: 'flex', alignItems: 'center', gap: 5 }}>
            steps
            <input
              type="number"
              min={8}
              max={60}
              value={steps}
              onChange={(e) => setSteps(Number(e.target.value))}
              className="input"
              style={{ width: 64, padding: '4px 6px', fontSize: 11 }}
            />
          </label>
          <button type="button" className="btn btn-sm" onClick={() => void refreshPlan()} disabled={loading}>
            <RefreshCw size={12} className={loading ? 'spin' : ''} /> 刷新
          </button>
          {projectId && (
            <button
              type="button"
              className="btn btn-sm"
              title="打开当前工程目录"
              onClick={() => void window.cineforge.openProjectDirectory(projectId)}
            >
              <FolderOpen size={12} /> 工程目录
            </button>
          )}
        </div>
      </summary>

      <div style={{ padding: 14 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
          <button
            type="button"
            className="btn btn-sm btn-amber"
            disabled={batchDisabled || missingCount === 0}
            title={
              missingCount === 0
                ? '所有槽位均已生成；如需覆盖，请使用单图重绘或“全部重绘”'
                : '只生成缺失槽位，已有图片会跳过'
            }
            onClick={() =>
              void runGeneration({
                target: 'all',
                busyKey: 'all',
                confirmText: confirmBatch('美术槽位', missingCount),
              })
            }
          >
            {busyTarget === 'all' ? <Loader2 size={12} className="spin" /> : <Wand2 size={12} />}
            {missingCount ? `补全缺失（${missingCount}）` : '全部已生成'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={batchDisabled || missingCharacters === 0}
            title={
              missingCharacters === 0
                ? '角色槽位没有缺失；如需重绘，请使用角色卡内的单图重绘'
                : '只生成缺失的角色肖像与设定图，已有图片跳过'
            }
            onClick={() =>
              void runGeneration({
                target: 'characters',
                busyKey: 'all:characters',
                confirmText: confirmBatch('角色设定', missingCharacters),
              })
            }
          >
            角色全套{missingCharacters ? `（缺 ${missingCharacters}）` : ''}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={batchDisabled || missingSheets === 0}
            title={
              missingSheets === 0
                ? '三视图/表情/服化没有缺失；如需重绘，请使用对应槽位按钮'
                : '只生成缺失的三视图、表情和服化页，已有图片跳过'
            }
            onClick={() =>
              void runGeneration({
                target: 'sheets',
                busyKey: 'all:sheets',
                confirmText: confirmBatch('三视图/表情/服化', missingSheets),
              })
            }
          >
            三视图/表情/服化{missingSheets ? `（缺 ${missingSheets}）` : ''}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={batchDisabled || missingProps === 0}
            title={
              missingProps === 0
                ? '道具槽位没有缺失；如需重绘，请使用道具卡内的单图重绘'
                : '只生成缺失的独立道具图，已有图片跳过'
            }
            onClick={() =>
              void runGeneration({
                target: 'props',
                busyKey: 'all:props',
                confirmText: confirmBatch('独立道具', missingProps),
              })
            }
          >
            独立道具{missingProps ? `（缺 ${missingProps}）` : ''}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={batchDisabled || missingScenes === 0}
            title={
              missingScenes === 0
                ? '场景状态没有缺失；如需重绘，请使用场景槽位内的单图重绘'
                : '只生成缺失的场景状态图，已有图片跳过'
            }
            onClick={() =>
              void runGeneration({
                target: 'scenes',
                busyKey: 'all:scenes',
                confirmText: confirmBatch('场景状态', missingScenes),
              })
            }
          >
            场景状态{missingScenes ? `（缺 ${missingScenes}）` : ''}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={batchDisabled}
            title="强制重绘全部槽位；执行前会再次确认，旧图自动备份"
            onClick={() =>
              void runGeneration({
                target: 'all',
                force: true,
                busyKey: 'force-all',
                confirmText:
                  '将按固定 seed 重绘全部美术槽位，并覆盖当前文件；旧图会先备份到 versions 目录。确定继续？',
              })
            }
          >
            全部重绘
          </button>
          {projectId && (
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={Boolean(busyTarget)}
              title="只把已经生成的图片路径和资产信息写入工程，不会调用模型生成"
              onClick={() => void syncToProject()}
            >
              同步到工程
            </button>
          )}
        </div>

        {(busyTarget || log || error) && (
          <div
            style={{
              marginBottom: 14,
              padding: '9px 11px',
              borderRadius: 9,
              background: error ? 'rgba(239,123,123,.09)' : 'rgba(121,214,163,.07)',
              border: `1px solid ${error ? 'rgba(239,123,123,.25)' : 'rgba(121,214,163,.18)'}`,
              color: error ? '#ff9b9b' : '#b9c4d0',
              fontSize: 11.5,
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <div style={{ whiteSpace: 'pre-wrap', maxHeight: 92, overflow: 'auto', flex: 1 }}>
              {error || log || '准备中…'}
            </div>
            {busyTarget && activeTaskId && (
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                disabled={cancelling}
                onClick={() => void cancelGeneration()}
                style={{ flexShrink: 0, padding: '3px 8px' }}
              >
                {cancelling ? <Loader2 size={12} className="spin" /> : <Square size={10} />}
                {cancelling ? '取消中' : '取消任务'}
              </button>
            )}
          </div>
        )}

        {unmatchedCharacterGroups.map((group) => (
          <BibleGroup
            key={group.ownerId}
            title={`未匹配角色：${group.ownerName}`}
            items={group.items}
            busyId={busyTarget}
            globalBusy={Boolean(busyTarget)}
            onGenerate={(item) =>
              void runGeneration({
                onlyId: item.id,
                force: item.exists,
                varySeed: item.exists,
                busyKey: item.id,
                confirmText: item.exists
                  ? `将使用新的变体种子重新生成「${item.label}」，旧图会先备份。确定继续？`
                  : undefined,
              })
            }
            onRemoveGroup={() => removeGroup('characters', group)}
          />
        ))}
        {unmatchedLocationGroups.map((group) => (
          <BibleGroup
            key={group.ownerId}
            title={`未匹配场景：${group.ownerName}`}
            items={group.items}
            busyId={busyTarget}
            globalBusy={Boolean(busyTarget)}
            onGenerate={(item) =>
              void runGeneration({
                onlyId: item.id,
                force: item.exists,
                varySeed: item.exists,
                busyKey: item.id,
                confirmText: item.exists
                  ? `将使用新的变体种子重新生成「${item.label}」，旧图会先备份。确定继续？`
                  : undefined,
              })
            }
            onRemoveGroup={() => removeGroup('scenes', group)}
          />
        ))}
        {unmatchedPropGroups.map((group) => (
          <BibleGroup
            key={group.ownerId}
            title={`未匹配道具：${group.ownerName}`}
            items={group.items}
            busyId={busyTarget}
            globalBusy={Boolean(busyTarget)}
            onGenerate={(item) =>
              void runGeneration({
                onlyId: item.id,
                force: item.exists,
                varySeed: item.exists,
                busyKey: item.id,
                confirmText: item.exists
                  ? `将使用新的变体种子重新生成「${item.label}」，旧图会先备份。确定继续？`
                  : undefined,
              })
            }
            onRemoveGroup={() => removeGroup('props', group)}
          />
        ))}
        {unmatchedCharacterGroups.length === 0 &&
          unmatchedLocationGroups.length === 0 &&
          unmatchedPropGroups.length === 0 && (
            <div style={{ fontSize: 11.5, color: '#777e91' }}>
              所有角色、场景和道具槽位均已归并到下方美术卡片。
            </div>
          )}
      </div>
    </details>
  );
}

function ShotStatus({ shot }: { shot: PipelineShotStatus }) {
  if (shot.status === 'rendered') {
    return (
      <span
        title="本镜 AI 视频已生成，可进入声画剪辑与整集合成"
        style={{ color: '#79d6a3', fontSize: 11.5, display: 'inline-flex', gap: 4, alignItems: 'center' }}
      >
        <CheckCircle2 size={12} /> AI视频已生成
      </span>
    );
  }
  if (shot.keyframe) {
    return <span style={{ color: '#e5b95c', fontSize: 11.5, display: 'inline-flex', gap: 4, alignItems: 'center' }}><Clock3 size={12} /> 渲染中/待渲染</span>;
  }
  return <span style={{ color: '#ef7b7b', fontSize: 11.5, display: 'inline-flex', gap: 4, alignItems: 'center' }}><AlertTriangle size={12} /> 缺关键帧</span>;
}

export function StoryboardPipelinePanel({
  productionDir,
  projectId,
  defaultOpen = true,
}: {
  productionDir?: string | null;
  projectId?: string;
  defaultOpen?: boolean;
}) {
  const { snapshot, loading, refresh } = usePipelineSnapshot(productionDir);
  const rendered = snapshot?.shots.filter((s) => s.status === 'rendered').length ?? 0;
  return (
    <PanelShell
      title={`镜头素材生产队列 · ${rendered}/${snapshot?.shots.length ?? 0}`}
      hint="关键帧与 AI 视频按镜号自动匹配；可逐镜选版、重生成，并在声画剪辑中完成整集合成。"
      snapshot={snapshot}
      loading={loading}
      onRefresh={() => void refresh()}
      projectId={projectId}
      defaultOpen={defaultOpen}
    >
      <div style={{ display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 8 }}>
        {snapshot?.shots.map((shot) => (
          <article key={shot.shotId} style={{ width: 250, flex: '0 0 250px', background: 'rgba(255,255,255,.04)', border: '1px solid rgba(255,255,255,.08)', borderRadius: 12, overflow: 'hidden' }}>
            <div style={{ display: 'flex', gap: 9, padding: 9 }}>
              {shot.keyframe?.url ? (
                <img src={shot.keyframe.url} alt={shot.shotId} style={{ width: 66, height: 118, objectFit: 'cover', borderRadius: 8 }} />
              ) : (
                <div style={{ width: 66, height: 118, borderRadius: 8, background: '#11131a', border: '1px dashed #34394a' }} />
              )}
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="mono" style={{ fontSize: 10.5, color: '#9ca3b5' }}>{String(shot.index).padStart(2, '0')} · {shot.shotId}</div>
                <div style={{ fontSize: 12.5, fontWeight: 650, lineHeight: 1.35, marginTop: 3, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{shot.title}</div>
                <div style={{ marginTop: 7 }}><ShotStatus shot={shot} /></div>
                <div style={{ fontSize: 10.5, color: '#858b9c', marginTop: 5 }}>
                  {shot.durationSec ? `${shot.durationSec.toFixed(1)}s` : ''}{shot.renderSteps ? ` · ${shot.renderSteps}步` : ''}{shot.renderElapsedSec ? ` · ${formatElapsed(shot.renderElapsedSec)}` : ''}
                </div>
              </div>
            </div>
            {shot.video?.url && <video src={shot.video.url} controls preload="metadata" style={{ width: '100%', maxHeight: 230, background: '#000' }} />}
          </article>
        ))}
      </div>
    </PanelShell>
  );
}

export function PostPipelinePanel({
  productionDir,
  projectId,
}: {
  productionDir?: string | null;
  projectId?: string;
}) {
  const { snapshot, loading, refresh } = usePipelineSnapshot(productionDir);
  const groups = snapshot?.groups ?? {};
  const reports = snapshot?.reports ?? [];
  const summary = useMemo(() => snapshot ? [
    { label: '声音文件', value: snapshot.counts.audio, icon: Images },
    { label: '字幕', value: snapshot.counts.subtitles, icon: Images },
    { label: 'AI视频', value: snapshot.counts.videos, icon: Video },
  ] : [], [snapshot]);

  return (
    <PanelShell
      title="声音母带、字幕与合成输出"
      hint="配音、程序化音效、响度母带、ASS/SRT 与最终合成报告统一回收到声画剪辑台。"
      snapshot={snapshot}
      loading={loading}
      onRefresh={() => void refresh()}
      projectId={projectId}
    >
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        {summary.map((item) => {
          const Icon = item.icon;
          return (
            <span key={item.label} className="pill-badge" style={{ fontSize: 11.5, padding: '6px 9px' }}>
              <Icon size={12} /> {item.label} {item.value}
            </span>
          );
        })}
      </div>
      <AssetRow title="声音母带" assets={groups['声音母带'] ?? []} compact />
      <AssetRow title="最终合成导出" assets={groups['剪辑输出'] ?? []} compact />
      <AssetRow title="字幕文件" assets={groups['字幕'] ?? []} compact />
      <AssetRow title="音效与配音（最近 120 个）" assets={(groups['声音文件'] ?? []).slice(-24)} compact />
      {reports.length > 0 && (
        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 10 }}>
          {reports.map((report) => (
            <button key={report.absPath} type="button" className="btn btn-sm" onClick={() => window.cineforge.openPathInShell(report.absPath)} title={report.absPath}>
              {report.name}
            </button>
          ))}
        </div>
      )}
    </PanelShell>
  );
}
