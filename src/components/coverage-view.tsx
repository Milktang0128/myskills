'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Link2,
  Minus,
  AlertTriangle,
  EyeOff,
  Zap,
  Crown,
  Upload,
  ChevronDown,
  HelpCircle,
  Globe,
  Settings as SettingsIcon,
  RefreshCw,
  FolderOpen,
  Copy,
  ArrowUpToLine,
  Replace,
} from 'lucide-react';
import type {
  CoverageCell,
  CoverageDrift,
  CoverageFilter,
  CoverageMatrix,
  CoverageRow,
  CoverageCellState,
  SkillFilter,
  SyncExecuteResult,
  SyncPlan,
} from '@shared/types';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PlatformBadge } from '@/components/platform-badge';
import { SyncConfirm } from '@/components/sync-confirm';
import { api } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { cn } from '@/lib/utils';

interface Props {
  /** Sidebar/search filter from the workspace; matrix narrows rows accordingly. */
  outerFilter: SkillFilter;
  /** Toast pipe — set from workspace, parent decides display. */
  onToast: (msg: string) => void;
  onSelectSkill: (id: string) => void;
  selectedSkillId: string | null;
  /** Notify workspace to refetch any shared state after a write. */
  onMutated?: () => void;
  /** Workspace navigation: empty-state guidance links into Settings. */
  onOpenSettings: () => void;
}

export function CoverageView({ outerFilter, onToast, onSelectSkill, selectedSkillId, onMutated, onOpenSettings }: Props) {
  const t = useT();
  const [matrix, setMatrix] = useState<CoverageMatrix | null>(null);
  const [filter, setFilter] = useState<CoverageFilter>('all');
  // Default "recently updated" — most user sessions start with "what did I
  // just touch?". Out-of-sync first looks tidy on paper but on a healthy
  // library many rows are already in sync, so users hit the matrix to look
  // for recent activity more often than to triage drift. Triage is still
  // one click away in the sort dropdown.
  const [sort, setSort] = useState<CoverageSort>('updated');
  const [pendingPlan, setPendingPlan] = useState<SyncPlan | null>(null);
  const [planOpen, setPlanOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bridgeReady, setBridgeReady] = useState(false);
  // Snapshot of rows captured the moment they were acted on. While a row's
  // skillId is in this Map, sortRows uses the snapshot's state to compute
  // sort keys — so the row visually stays where the user clicked, even
  // though the underlying data now says "in sync". Clears on sort/filter
  // change (deliberate user reset) and on view re-mount (next visit).
  const [pinnedRows, setPinnedRows] = useState<Map<string, CoverageRow>>(
    () => new Map(),
  );

  const MATRIX_FILTERS: { value: CoverageFilter; label: string; hint: string }[] = useMemo(
    () => [
      { value: 'all', label: t('matrix.filter.all'), hint: t('matrix.filter.all.hint') },
      { value: 'gaps', label: t('matrix.filter.gaps'), hint: t('matrix.filter.gaps.hint') },
      { value: 'orphans', label: t('matrix.filter.orphans'), hint: t('matrix.filter.orphans.hint') },
      { value: 'drift', label: t('matrix.filter.drift'), hint: t('matrix.filter.drift.hint') },
      { value: 'broken', label: t('matrix.filter.broken'), hint: t('matrix.filter.broken.hint') },
    ],
    [t],
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.myskills) {
      setBridgeReady(true);
      return;
    }
    const iv = setInterval(() => {
      if (window.myskills) {
        setBridgeReady(true);
        clearInterval(iv);
      }
    }, 50);
    return () => clearInterval(iv);
  }, []);

  const refresh = async () => {
    if (!bridgeReady) return;
    setMatrix(await api.coverage.matrix());
  };

  async function presentPlan(plan: SyncPlan) {
    if (plan.items.length > 0 && plan.items.every((item) => item.action === 'skip')) {
      await api.scan.run();
      await refresh();
      onMutated?.();
      onToast(t('matrix.toast.alreadyCurrent'));
      return;
    }
    setPendingPlan(plan);
    setPlanOpen(true);
  }

  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeReady]);

  useEffect(() => {
    if (!bridgeReady) return;
    const off = api.on.scanFinished(() => refresh());
    return () => off();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridgeReady]);

  // Apply both the outer filter (sidebar/search) and the matrix-specific filter.
  const filteredRows = useMemo(() => {
    if (!matrix) return [];
    const q = outerFilter.search?.trim().toLowerCase() ?? '';
    return matrix.rows.filter((r) => {
      if (q) {
        if (!r.skillName.toLowerCase().includes(q) && !(r.description ?? '').toLowerCase().includes(q)) {
          return false;
        }
      }
      // Sidebar platform filter: skill must have a non-missing cell on at least one selected platform.
      if (outerFilter.platforms && outerFilter.platforms.length > 0) {
        const anyMatch = outerFilter.platforms.some((p) => r.cells[p]?.state && r.cells[p]!.state !== 'missing');
        if (!anyMatch) return false;
      }
      // Sidebar scenario filter is honored in matrix by reusing the skill list filter shape.
      // For now: matrix uses skillIds from the skills.list API to know membership. We can't easily
      // join in the matrix endpoint without a separate query, so we accept the cost of an extra
      // skill list when scenario is set.
      // (Implemented in useEffect below to keep this filter pure.)
      const anyBroken = matrix.platforms.some((p) => r.cells[p]?.state === 'broken');
      switch (filter) {
        case 'gaps':
          return r.hasCanonicalSource && r.missingOn.length > 0;
        case 'orphans':
          return !r.hasCanonicalSource;
        case 'drift':
          return r.hasDrift;
        case 'broken':
          return anyBroken;
        default:
          return true;
      }
    });
  }, [matrix, filter, outerFilter.search, outerFilter.platforms]);

  // Resolve scenario filter via skills.list (which already handles it).
  const [scenarioSkillIds, setScenarioSkillIds] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!bridgeReady) return;
    if (outerFilter.scenarioId == null) {
      setScenarioSkillIds(null);
      return;
    }
    let cancelled = false;
    api.skills.list({ scenarioId: outerFilter.scenarioId }).then((skills) => {
      if (!cancelled) setScenarioSkillIds(new Set(skills.map((s) => s.id)));
    });
    return () => { cancelled = true; };
  }, [bridgeReady, outerFilter.scenarioId]);

  const visibleRows = useMemo(() => {
    const filtered = scenarioSkillIds
      ? filteredRows.filter((r) => scenarioSkillIds.has(r.skillId))
      : filteredRows;
    if (!matrix) return filtered;
    return sortRows(filtered, sort, matrix, pinnedRows);
  }, [filteredRows, scenarioSkillIds, sort, matrix, pinnedRows]);

  // Clear pinned positions when the user takes a deliberate "re-orient"
  // action — switching sort or changing the upstream filter. Anything else
  // (refresh from scan completion, mutations on other rows) leaves pins
  // intact so the row the user just acted on stays put.
  useEffect(() => {
    setPinnedRows(new Map());
  }, [sort, outerFilter.search, outerFilter.scenarioId, outerFilter.scope, outerFilter.platforms, filter]);

  // "Syncable" = missing + stale on a non-canonical platform, for any row that
  // has a canonical source.
  const syncableTotal = useMemo(() => {
    if (!matrix) return 0;
    let total = 0;
    for (const r of visibleRows) {
      if (!r.hasCanonicalSource) continue;
      for (const p of matrix.platforms) {
        if (p === matrix.canonicalPlatform) continue;
        const cell = r.cells[p];
        if (!cell) continue;
        if (cell.state === 'missing' || cell.drift === 'stale') total += 1;
      }
    }
    return total;
  }, [visibleRows, matrix]);

  const orphanTotal = useMemo(
    () => visibleRows.filter((r) => !r.hasCanonicalSource).length,
    [visibleRows],
  );

  async function handleSyncRow(row: CoverageRow) {
    if (!matrix) return;
    setBusy(true);
    try {
      // Include both missing AND stale platforms — planner will skip whatever's
      // already in sync and emit symlink_replace for stale.
      const targets = matrix.platforms.filter((p) => {
        if (p === matrix.canonicalPlatform) return false;
        const cell = row.cells[p];
        if (!cell) return false;
        return cell.state === 'missing' || cell.drift === 'stale';
      });
      const plan = await api.sync.planFromCanonical([
        { skillId: row.skillId, targetPlatformIds: targets },
      ]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }
  async function handlePromoteRow(row: CoverageRow) {
    setBusy(true);
    try {
      const plan = await api.sync.planPromote([{ skillId: row.skillId }]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenCellLocation(cell: CoverageCell) {
    if (!cell.locationId) return;
    await api.skills.openLocation(cell.locationId, 'install');
  }

  async function handleCopyCellPath(cell: CoverageCell) {
    if (!cell.locationId) return;
    await api.skills.copyLocationPath(cell.locationId, 'install');
    onToast(t('matrix.cellMenu.copied'));
  }

  async function handlePlaceRealOnCell(row: CoverageRow, platformId: string) {
    if (!matrix) return;
    const sourceLocationId = realSourceLocationId(row, platformId, matrix);
    setBusy(true);
    try {
      const plan = await api.sync.planPlaceReal([
        sourceLocationId
          ? { skillId: row.skillId, targetPlatformId: platformId, sourceLocationId }
          : { skillId: row.skillId, targetPlatformId: platformId },
      ]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyRealToCell(row: CoverageRow, platformId: string) {
    if (!matrix) return;
    const sourceLocationId = realSourceLocationId(row, platformId, matrix);
    setBusy(true);
    try {
      const plan = await api.sync.planCopyReal([
        sourceLocationId
          ? { skillId: row.skillId, targetPlatformId: platformId, sourceLocationId }
          : { skillId: row.skillId, targetPlatformId: platformId },
      ]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  async function handleSetCellAsCopy(row: CoverageRow, platformId: string, forceReplace = false) {
    setBusy(true);
    try {
      const plan = await api.sync.planFromCanonical([
        { skillId: row.skillId, targetPlatformIds: [platformId], forceReplace },
      ]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableCell(row: CoverageRow, cell: CoverageCell) {
    if (!cell.locationId) return;
    setBusy(true);
    try {
      const plan = await api.sync.planToggleDisabled([
        { skillId: row.skillId, locationId: cell.locationId, disable: true },
      ]);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncAllGaps() {
    if (!matrix) return;
    setBusy(true);
    try {
      const requests = visibleRows
        .filter((r) => r.hasCanonicalSource)
        .map((r) => ({
          skillId: r.skillId,
          targetPlatformIds: matrix.platforms.filter((p) => {
            if (p === matrix.canonicalPlatform) return false;
            const cell = r.cells[p];
            if (!cell) return false;
            return cell.state === 'missing' || cell.drift === 'stale';
          }),
        }))
        .filter((r) => (r.targetPlatformIds?.length ?? 0) > 0);
      const plan = await api.sync.planFromCanonical(requests);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }
  async function handlePromoteAll() {
    setBusy(true);
    try {
      const requests = visibleRows
        .filter((r) => !r.hasCanonicalSource)
        .map((r) => ({ skillId: r.skillId }));
      const plan = await api.sync.planPromote(requests);
      await presentPlan(plan);
    } finally {
      setBusy(false);
    }
  }

  function onApplied(result: SyncExecuteResult) {
    if (result.failed.length) {
      onToast(
        t('matrix.toast.appliedFailed', {
          applied: result.applied.length,
          skipped: result.skipped.length,
          failed: result.failed.length,
        }),
      );
    } else {
      onToast(
        t('matrix.toast.applied', {
          applied: result.applied.length,
          skipped: result.skipped.length,
        }),
      );
    }
    // Pin the just-acted-on rows to their CURRENT state before refresh() pulls
    // in the new (in-sync) data. sortRows will keep using these snapshots as
    // the sort key, so the rows stay where the user clicked. Don't overwrite
    // a row that's already pinned — preserve the original anchor.
    const affected = new Set(result.applied.map((i) => i.skillId));
    if (matrix && affected.size > 0) {
      setPinnedRows((prev) => {
        const next = new Map(prev);
        for (const id of affected) {
          if (next.has(id)) continue;
          const row = matrix.rows.find((r) => r.skillId === id);
          if (row) next.set(id, row);
        }
        return next;
      });
    }
    refresh();
    onMutated?.();
  }

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {MATRIX_FILTERS.map((f) => (
            <button
              key={f.value}
              onClick={() => setFilter(f.value)}
              aria-pressed={filter === f.value}
              className={cn(
                'rounded-md border px-2.5 py-1 text-xs',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
                filter === f.value
                  ? 'border-transparent bg-primary text-primary-foreground'
                  : 'hover:bg-accent',
              )}
              title={f.hint}
            >
              {f.label}
            </button>
          ))}
          {matrix && (
            <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted-foreground">
              {t('matrix.canonicalLabel')}
              <PlatformBadge platformId={matrix.canonicalPlatform} />
              <Crown className="h-3 w-3 text-amber-500" />
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div className="relative inline-flex items-center">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as CoverageSort)}
              aria-label={t('matrix.sort.label')}
              title={t('matrix.sort.tooltip')}
              className="h-8 appearance-none rounded border border-input bg-background py-0.5 pl-3 pr-8 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
            >
              <option value="unsynced">{t('matrix.sort.unsynced')}</option>
              <option value="updated">{t('matrix.sort.updated')}</option>
              <option value="name">{t('matrix.sort.name')}</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 h-3.5 w-3.5 text-muted-foreground" />
          </div>
          {orphanTotal > 0 && (
            <Button
              size="sm"
              variant="outline"
              onClick={handlePromoteAll}
              disabled={busy}
              title={t('matrix.bulk.promote.title')}
              className="gap-1.5"
            >
              <Upload className="h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0">
                {orphanTotal === 1
                  ? t('matrix.bulk.promote', { count: orphanTotal })
                  : t('matrix.bulk.promotePlural', { count: orphanTotal })}
              </span>
            </Button>
          )}
          <Button
            size="sm"
            onClick={handleSyncAllGaps}
            disabled={busy || syncableTotal === 0}
            className="gap-1.5"
            title={
              syncableTotal === 0
                ? t('matrix.bulk.sync.titleNone')
                : t('matrix.bulk.sync.title')
            }
          >
            <Zap className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">
              {syncableTotal === 1
                ? t('matrix.bulk.sync', { count: syncableTotal })
                : t('matrix.bulk.syncPlural', { count: syncableTotal })}
            </span>
          </Button>
        </div>
      </div>

      <ScrollArea className="flex-1 scrollbar-thin">
        <div className="px-4 py-3">
          <Table
            matrix={matrix}
            rows={visibleRows}
            selectedSkillId={selectedSkillId}
            onSyncRow={handleSyncRow}
            onPromoteRow={handlePromoteRow}
            onOpenCellLocation={handleOpenCellLocation}
            onCopyCellPath={handleCopyCellPath}
            onPlaceReal={handlePlaceRealOnCell}
            onCopyReal={handleCopyRealToCell}
            onSetCellAsCopy={handleSetCellAsCopy}
            onDisableCell={handleDisableCell}
            onSelectRow={onSelectSkill}
            busy={busy}
            onOpenSettings={onOpenSettings}
          />
          {matrix && visibleRows.length > 0 && <Legend />}
        </div>
      </ScrollArea>

      <SyncConfirm
        open={planOpen}
        plan={pendingPlan}
        canonicalPlatform={matrix?.canonicalPlatform ?? 'shared'}
        onOpenChange={setPlanOpen}
        onApplied={onApplied}
      />
    </div>
  );
}

function Table({
  matrix,
  rows,
  selectedSkillId,
  onSyncRow,
  onPromoteRow,
  onOpenCellLocation,
  onCopyCellPath,
  onPlaceReal,
  onCopyReal,
  onSetCellAsCopy,
  onDisableCell,
  onSelectRow,
  busy,
  onOpenSettings,
}: {
  matrix: CoverageMatrix | null;
  rows: CoverageRow[];
  selectedSkillId: string | null;
  onSyncRow: (r: CoverageRow) => void;
  onPromoteRow: (r: CoverageRow) => void;
  onOpenCellLocation: (cell: CoverageCell) => void;
  onCopyCellPath: (cell: CoverageCell) => void;
  onPlaceReal: (row: CoverageRow, platformId: string) => void;
  onCopyReal: (row: CoverageRow, platformId: string) => void;
  onSetCellAsCopy: (row: CoverageRow, platformId: string, forceReplace?: boolean) => void;
  onDisableCell: (row: CoverageRow, cell: CoverageCell) => void;
  onSelectRow: (id: string) => void;
  busy: boolean;
  onOpenSettings: () => void;
}) {
  const t = useT();
  const [openCellKey, setOpenCellKey] = useState<string | null>(null);
  useEffect(() => {
    if (!openCellKey) return;
    const close = () => setOpenCellKey(null);
    window.addEventListener('click', close);
    return () => window.removeEventListener('click', close);
  }, [openCellKey]);
  if (!matrix) {
    return <div className="p-6 text-sm text-muted-foreground">{t('matrix.loading')}</div>;
  }
  if (rows.length === 0) {
    // Two distinct empty states: nothing in the workspace at all (offer
    // next steps), vs the active filter has no matches (just a hint).
    const noSkillsAnywhere = matrix.rows.length === 0;
    if (noSkillsAnywhere) {
      return <EmptyCoverageGuidance onOpenSettings={onOpenSettings} />;
    }
    return (
      <div className="p-6 text-sm text-muted-foreground">{t('matrix.empty')}</div>
    );
  }
  return (
    <table className="w-full text-sm">
      <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur">
        <tr className="border-b">
          <th className="px-3 py-2 text-left font-medium">{t('matrix.col.skill')}</th>
          {matrix.platforms.map((p) => (
            <th
              key={p}
              className={cn(
                'px-3 py-2 text-center font-medium',
                // Canonical column: visible amber wash on the header + side
                // rules. amber-50 (#fffbeb) is pale enough that it doesn't
                // compete with the inner-cell state glyphs (broken/stale
                // still read cleanly on top), but provides the column-wide
                // identity the side-strokes-only version was missing.
                p === matrix.canonicalPlatform &&
                  'bg-amber-50 dark:bg-amber-900/25 border-x border-amber-200/80 dark:border-amber-800/40',
              )}
            >
              <div className="inline-flex items-center gap-1">
                {p === matrix.canonicalPlatform && (
                  <Crown className="h-3 w-3 text-amber-500" aria-label="canonical platform" />
                )}
                <PlatformBadge platformId={p} />
              </div>
            </th>
          ))}
          <th className="px-3 py-2 text-right font-medium w-44">{t('matrix.col.action')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const targets = row.missingOn.filter((p) => p !== matrix.canonicalPlatform);
          const gapCount = targets.length;
          const staleCount = matrix.platforms.filter(
            (p) => p !== matrix.canonicalPlatform && row.cells[p]?.drift === 'stale',
          ).length;
          const isOrphan = !row.hasCanonicalSource;
          const canSync = row.hasCanonicalSource && (gapCount > 0 || staleCount > 0);
          const isSelected = selectedSkillId === row.skillId;
          const syncedOutsideMain =
            row.hasCanonicalSource &&
            !canSync &&
            row.cells[matrix.canonicalPlatform]?.state === 'symlink';

          let actionNode: React.ReactNode;
          if (isOrphan) {
            actionNode = (
              <Button size="sm" variant="outline" onClick={() => onPromoteRow(row)} disabled={busy}>
                {t('matrix.action.promote')}
              </Button>
            );
          } else if (canSync) {
            const label =
              gapCount > 0 && staleCount > 0
                ? t('matrix.action.syncTotal', { count: gapCount + staleCount })
                : staleCount > 0
                ? t('matrix.action.replaceStale', { count: staleCount })
                : gapCount === 1
                ? t('matrix.action.fillGap', { count: gapCount })
                : t('matrix.action.fillGaps', { count: gapCount });
            actionNode = (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onSyncRow(row)}
                disabled={busy}
                title={
                  staleCount > 0
                    ? t('matrix.action.syncTitle.stale', { count: staleCount })
                    : undefined
                }
              >
                {label}
              </Button>
            );
          } else {
            actionNode = (
              <span className={cn('text-[11px]', syncedOutsideMain ? 'text-amber-700' : 'text-emerald-600')}>
                {syncedOutsideMain ? t('matrix.action.syncedOutsideMain') : t('matrix.action.inSync')}
              </span>
            );
          }

          return (
            <tr
              key={row.skillId}
              onClick={() => onSelectRow(row.skillId)}
              className={cn(
                'cursor-pointer border-b hover:bg-accent/30',
                isSelected && 'bg-accent/50',
              )}
            >
              <td className="px-3 py-2">
                <div className="font-medium truncate max-w-[280px]" title={row.skillName}>
                  {row.skillName}
                </div>
                {row.description && (
                  <div
                    className="truncate text-[11px] text-muted-foreground max-w-[280px]"
                    title={row.description}
                  >
                    {row.description}
                  </div>
                )}
              </td>
              {matrix.platforms.map((p) => {
                const cell = row.cells[p];
                const cellKey = `${row.skillId}:${p}`;
                return (
                  <td
                    key={p}
                    onClick={(e) => e.stopPropagation()}
                    className={cn(
                      'cursor-default px-3 py-2 text-center',
                      // Canonical column body: lighter amber wash than the
                      // header so the eye still reads the header as "louder"
                      // but every cell in the column is now visibly tied
                      // back to it. Row hover/selected accents don't paint
                      // <td>s, so this wash stays through interaction states.
                      p === matrix.canonicalPlatform &&
                        'bg-amber-50/60 dark:bg-amber-900/15 border-x border-amber-200/60 dark:border-amber-800/30',
                    )}
                  >
                    <CellActionMenu
                      row={row}
                      platformId={p}
                      matrix={matrix}
                      cell={cell}
                      open={openCellKey === cellKey}
                      busy={busy}
                      onOpenChange={(open) => setOpenCellKey(open ? cellKey : null)}
                      onOpenLocation={onOpenCellLocation}
                      onCopyPath={onCopyCellPath}
                      onPlaceReal={onPlaceReal}
                      onCopyReal={onCopyReal}
                      onReplaceWithCopy={onSetCellAsCopy}
                      onDisable={onDisableCell}
                    />
                  </td>
                );
              })}
              <td className="px-3 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                {actionNode}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function CellGlyph({
  state,
  drift,
  isCanonical,
}: {
  state: CoverageCellState;
  drift?: CoverageDrift;
  isCanonical: boolean;
}) {
  const t = useT();
  const stale = drift === 'stale';
  const label = describeCell(state, drift, isCanonical, t);
  const wrapper = (icon: React.ReactNode, tone: string) => (
    <span className={cn('inline-flex items-center gap-1', tone)} title={label} aria-label={label}>
      {icon}
      {stale && <span className="text-[9px] uppercase tracking-wider">{t('matrix.cellTag.stale')}</span>}
    </span>
  );
  switch (state) {
    case 'present':
      return wrapper(
        <Check className="h-4 w-4" />,
        isCanonical ? 'text-amber-600' : stale ? 'text-amber-600' : 'text-emerald-600',
      );
    case 'symlink':
      return wrapper(<Link2 className="h-4 w-4" />, 'text-blue-600');
    case 'symlink_other':
      return wrapper(<Link2 className="h-4 w-4 -rotate-45" />, 'text-amber-700');
    case 'broken':
      return wrapper(<AlertTriangle className="h-4 w-4" />, 'text-destructive');
    case 'disabled':
      return wrapper(<EyeOff className="h-4 w-4" />, 'text-muted-foreground');
    case 'missing':
    default:
      return wrapper(<Minus className="h-4 w-4 text-muted-foreground/40" />, '');
  }
}

function CellActionMenu({
  row,
  platformId,
  matrix,
  cell,
  open,
  busy,
  onOpenChange,
  onOpenLocation,
  onCopyPath,
  onPlaceReal,
  onCopyReal,
  onReplaceWithCopy,
  onDisable,
}: {
  row: CoverageRow;
  platformId: string;
  matrix: CoverageMatrix;
  cell: CoverageCell | undefined;
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenLocation: (cell: CoverageCell) => void;
  onCopyPath: (cell: CoverageCell) => void;
  onPlaceReal: (row: CoverageRow, platformId: string) => void;
  onCopyReal: (row: CoverageRow, platformId: string) => void;
  onReplaceWithCopy: (row: CoverageRow, platformId: string, forceReplace?: boolean) => void;
  onDisable: (row: CoverageRow, cell: CoverageCell) => void;
}) {
  const t = useT();
  const state = cell?.state ?? 'missing';
  const isCanonical = platformId === matrix.canonicalPlatform;
  const canonicalCell = row.cells[matrix.canonicalPlatform];
  const canonicalHasRealSource = canonicalCell?.state === 'present';
  const hasLocation = Boolean(cell?.locationId);
  const label = describeCell(state, cell?.drift, isCanonical, t);
  const canPlaceReal = Boolean(realSourceLocationId(row, platformId, matrix));
  const canCopyReal = canPlaceReal && hasLocation;
  const canReplace =
    !isCanonical &&
    row.hasCanonicalSource &&
    hasLocation &&
    (cell?.drift === 'stale' || state === 'broken' || state === 'symlink_other');
  const canSetAsCopy =
    !isCanonical &&
    row.hasCanonicalSource &&
    canonicalHasRealSource &&
    hasLocation &&
    state === 'present' &&
    cell?.drift !== 'stale';
  const canDisable = hasLocation && state !== 'missing' && state !== 'disabled';
  const hasWriteAction = canPlaceReal || canCopyReal || canReplace || canSetAsCopy || canDisable;

  async function run(action: () => void | Promise<void>) {
    onOpenChange(false);
    await action();
  }

  return (
    <span className={cn('relative inline-flex', open && 'z-50')}>
      <button
        type="button"
        disabled={state === 'missing' || busy}
        onClick={(e) => {
          e.stopPropagation();
          if (state !== 'missing') onOpenChange(!open);
        }}
        title={label}
        aria-label={label}
        className={cn(
          'inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-transparent px-1',
          'hover:border-border hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
          'disabled:cursor-default disabled:opacity-100 disabled:hover:border-transparent disabled:hover:bg-transparent',
        )}
      >
        <CellGlyph state={state} drift={cell?.drift} isCanonical={isCanonical} />
      </button>
      {open && cell && (
        <span
          role="menu"
          className="absolute left-1/2 top-full z-[100] mt-1 w-44 -translate-x-1/2 border border-border bg-white p-1 text-left text-xs text-foreground shadow-2xl ring-1 ring-black/5 dark:bg-zinc-900 dark:text-zinc-50 dark:ring-white/10"
          onClick={(e) => e.stopPropagation()}
        >
          <CellMenuButton
            icon={<FolderOpen className="h-3.5 w-3.5" />}
            label={t('matrix.cellMenu.open')}
            onClick={() => run(() => onOpenLocation(cell))}
          />
          <CellMenuButton
            icon={<Copy className="h-3.5 w-3.5" />}
            label={t('matrix.cellMenu.copy')}
            onClick={() => run(() => onCopyPath(cell))}
          />
          {hasWriteAction && <span className="my-1 block h-px bg-border" />}
          {canPlaceReal && (
            <CellMenuButton
              icon={<ArrowUpToLine className="h-3.5 w-3.5" />}
              label={t('matrix.cellMenu.placeRealHere')}
              onClick={() => run(() => onPlaceReal(row, platformId))}
            />
          )}
          {canCopyReal && (
            <CellMenuButton
              icon={<Copy className="h-3.5 w-3.5" />}
              label={t('matrix.cellMenu.copyRealHere')}
              onClick={() => run(() => onCopyReal(row, platformId))}
            />
          )}
          {canSetAsCopy && (
            <CellMenuButton
              icon={<Link2 className="h-3.5 w-3.5" />}
              label={t('matrix.cellMenu.setAsCopy')}
              onClick={() => run(() => onReplaceWithCopy(row, platformId, true))}
            />
          )}
          {canReplace && (
            <CellMenuButton
              icon={<Replace className="h-3.5 w-3.5" />}
              label={t('matrix.cellMenu.replaceOld')}
              onClick={() => run(() => onReplaceWithCopy(row, platformId))}
            />
          )}
          {canDisable && (
            <CellMenuButton
              icon={<EyeOff className="h-3.5 w-3.5" />}
              label={t('matrix.cellMenu.disable')}
              danger
              onClick={() => run(() => onDisable(row, cell))}
            />
          )}
        </span>
      )}
    </span>
  );
}

function CellMenuButton({
  icon,
  label,
  danger = false,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        danger && 'text-destructive hover:text-destructive',
      )}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}

function describeCell(
  state: CoverageCellState,
  drift: CoverageDrift | undefined,
  isCanonical: boolean,
  t: ReturnType<typeof useT>,
): string {
  switch (state) {
    case 'present':
      if (isCanonical) return t('matrix.cell.canonical');
      if (drift === 'stale') return t('matrix.cell.stale');
      if (drift === 'only_here') return t('matrix.cell.onlyHere');
      return t('matrix.cell.present');
    case 'symlink':
      return t('matrix.cell.symlink');
    case 'symlink_other':
      return t('matrix.cell.symlink_other');
    case 'broken':
      return t('matrix.cell.broken');
    case 'disabled':
      return t('matrix.cell.disabled');
    case 'missing':
    default:
      return t('matrix.cell.missing');
  }
}

function realSourceLocationId(
  row: CoverageRow,
  platformId: string,
  matrix: CoverageMatrix,
): number | undefined {
  const cell = row.cells[platformId];
  if (cell?.locationId && cell.state !== 'missing' && cell.state !== 'disabled') {
    return cell.locationId;
  }

  if (cell?.realPath) {
    const sameRealPath = matrix.platforms
      .map((p) => row.cells[p])
      .find(
        (candidate) =>
          candidate?.locationId &&
          candidate.state !== 'missing' &&
          candidate.state !== 'disabled' &&
          candidate.realPath === cell.realPath,
      );
    if (sameRealPath?.locationId) return sameRealPath.locationId;
  }

  const canonicalCell = row.cells[matrix.canonicalPlatform];
  if (
    canonicalCell?.locationId &&
    canonicalCell.state !== 'missing' &&
    canonicalCell.state !== 'disabled'
  ) {
    return canonicalCell.locationId;
  }

  const fallback = matrix.platforms
    .map((p) => row.cells[p])
    .find(
      (candidate) =>
        candidate?.locationId &&
        candidate.state !== 'missing' &&
        candidate.state !== 'disabled',
    );
  if (fallback?.locationId) return fallback.locationId;

  return undefined;
}

function Legend() {
  const t = useT();
  return (
    <div className="mt-4 rounded-md border bg-card/40 px-3 py-2 text-[11px] text-muted-foreground">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <span className="inline-flex items-center gap-1">
          <Crown className="h-3 w-3 text-amber-500" /> {t('matrix.legend.canonical')}
        </span>
        <span className="inline-flex items-center gap-1">
          <Check className="h-3 w-3 text-emerald-600" /> {t('matrix.legend.inSync')}
        </span>
        <span className="inline-flex items-center gap-1">
          <Check className="h-3 w-3 text-amber-600" /> {t('matrix.legend.stale')}
        </span>
        <span className="inline-flex items-center gap-1">
          <Link2 className="h-3 w-3 text-blue-600" /> {t('matrix.legend.symlinkCanonical')}
        </span>
        <span className="inline-flex items-center gap-1">
          <Link2 className="h-3 w-3 -rotate-45 text-amber-700" /> {t('matrix.legend.symlinkOther')}
        </span>
        <span className="inline-flex items-center gap-1">
          <AlertTriangle className="h-3 w-3 text-destructive" /> {t('matrix.legend.broken')}
        </span>
        <span className="inline-flex items-center gap-1">
          <EyeOff className="h-3 w-3 text-muted-foreground" /> {t('matrix.legend.disabled')}
        </span>
        <span className="inline-flex items-center gap-1">
          <Minus className="h-3 w-3 text-muted-foreground/40" /> {t('matrix.legend.missing')}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2">
        <HelpCircle className="h-3 w-3" />
        {t('matrix.legend.help')}
      </div>
    </div>
  );
}

/**
 * Shown when the matrix has zero rows total (no skills anywhere on disk),
 * not when the active filter happens to be empty. Gives the user three
 * concrete next steps instead of a flat "No skills" line.
 */
function EmptyCoverageGuidance({ onOpenSettings }: { onOpenSettings: () => void }) {
  const t = useT();
  return (
    <div className="mx-auto mt-8 max-w-md px-6">
      <div className="rounded-lg border bg-card p-5">
        <h2 className="text-base font-semibold">{t('matrix.empty.guidance.title')}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('matrix.empty.guidance.body')}
        </p>
        <ul className="mt-4 space-y-2">
          <li className="flex items-start gap-3 rounded-md border bg-background p-3">
            <Globe className="mt-0.5 h-4 w-4 shrink-0 text-violet-500" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">
                {t('matrix.empty.guidance.discover.title')}
              </div>
              <div className="text-xs text-muted-foreground">
                {t('matrix.empty.guidance.discover.body')}
              </div>
            </div>
          </li>
          <li className="flex items-start gap-3 rounded-md border bg-background p-3">
            <SettingsIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="hover:underline focus-visible:outline-none focus-visible:underline"
                >
                  {t('matrix.empty.guidance.settings.title')}
                </button>
              </div>
              <div className="text-xs text-muted-foreground">
                {t('matrix.empty.guidance.settings.body')}
              </div>
            </div>
          </li>
          <li className="flex items-start gap-3 rounded-md border bg-background p-3">
            <RefreshCw className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">
                {t('matrix.empty.guidance.rescan.title')}
              </div>
              <div className="text-xs text-muted-foreground">
                {t('matrix.empty.guidance.rescan.body')}
              </div>
            </div>
          </li>
        </ul>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Row sorting
// ---------------------------------------------------------------------------

type CoverageSort = 'unsynced' | 'updated' | 'name';

/**
 * "Concern score" for a row — higher means more attention needed. Used by
 * the "out of sync first" sort to bubble actionable rows to the top.
 *
 * Weights are deliberately loose — they only need to give a stable ordering
 * within the actionable set, not be a precise risk metric. Anything with
 * score > 0 ranks above clean rows.
 */
function concernScore(row: CoverageRow, matrix: CoverageMatrix): number {
  let score = 0;
  score += row.missingOn.length * 2;
  if (!row.hasCanonicalSource) score += 5;
  for (const p of matrix.platforms) {
    const cell = row.cells[p];
    if (!cell) continue;
    if (cell.drift === 'stale') score += 2;
    if (cell.state === 'broken') score += 3;
  }
  return score;
}

function maxRowMtime(row: CoverageRow, matrix: CoverageMatrix): number {
  let max = 0;
  for (const p of matrix.platforms) {
    const mtime = row.cells[p]?.mtime;
    if (mtime != null && mtime > max) max = mtime;
  }
  return max;
}

function sortRows(
  rows: CoverageRow[],
  sort: CoverageSort,
  matrix: CoverageMatrix,
  pinnedRows?: Map<string, CoverageRow>,
): CoverageRow[] {
  const sorted = [...rows];
  // For pinned rows, compute the sort key from their snapshot at the moment
  // they were acted on — not the current state. This keeps a row visually in
  // place after sync completes; the user's mental "I clicked there" anchor
  // doesn't get yanked. Snapshots clear when the user changes sort/filter or
  // re-enters the view, at which point natural sort takes over.
  const keyRow = (r: CoverageRow): CoverageRow => pinnedRows?.get(r.skillId) ?? r;
  const byName = (a: CoverageRow, b: CoverageRow) =>
    a.skillName.localeCompare(b.skillName, undefined, { sensitivity: 'base' });
  switch (sort) {
    case 'unsynced':
      sorted.sort((a, b) => {
        const sa = concernScore(keyRow(a), matrix);
        const sb = concernScore(keyRow(b), matrix);
        return sa !== sb ? sb - sa : byName(a, b);
      });
      break;
    case 'updated':
      sorted.sort((a, b) => {
        const ma = maxRowMtime(keyRow(a), matrix);
        const mb = maxRowMtime(keyRow(b), matrix);
        return ma !== mb ? mb - ma : byName(a, b);
      });
      break;
    case 'name':
    default:
      sorted.sort(byName);
  }
  return sorted;
}
