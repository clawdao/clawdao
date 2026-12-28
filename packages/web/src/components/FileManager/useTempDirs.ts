/**
 * useTempDirs —— 「临时目录」页签的数据与动作（v1.0.38 / plan 166 §4.35–§4.36）。
 *
 * ## 为什么是 hook
 *
 * 页签标签上要显示「临时目录（N）」⇒ **面板必须知道目录数**；
 * 而列表、勾选、确认、删除又是这一块自己的事 ⇒ 数据与动作放 hook，
 * `SpaceTidyTempDirs.tsx` 只负责画（面板也不会被推过 800 行硬阈值）。
 *
 * ## 三条纪律
 *
 * 1. **删除只走 `deleteFiles`**（`delete_entry` 带 root ⇒ 整棵目录进 `.trash/`，30 天可还原）；
 * 2. **受保护目录默认不勾**（标过有用 / 成稿 / 被别的文件链进来），「全选」是用户显式动作；
 * 3. 目录没了（上一轮删过）⇒ 自动从勾选里去掉，不让用户「勾着一个不存在的东西」。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useDispatch } from 'react-redux';

import type { AppDispatch } from '../../store';
import { deleteFiles } from '../../store/slices/file.slice';
import { formatBytes } from '../../services/space/trash';
import {
  fetchTempDirs,
  type SpaceTempDirInfo,
} from '../../services/space/spaceTidyTempDirs';

export interface TempDirsApi {
  dirs: SpaceTempDirInfo[];
  /** 磁盘上还存在的目录。 */
  existing: SpaceTempDirInfo[];
  picked: Set<string>;
  pickedDirs: SpaceTempDirInfo[];
  totalFiles: number;
  totalBytes: number;
  loading: boolean;
  busy: boolean;
  confirming: boolean;
  error: string | null;
  notice: string | null;
  reload: () => Promise<void>;
  toggle: (dir: string) => void;
  /** 全选（**含**受保护目录 —— 用户显式动作，确认框会再报一次数）。 */
  pickAll: () => void;
  /** 只勾没有受保护文件的目录。 */
  pickAllSafe: () => void;
  clearPicked: () => void;
  setConfirming: (v: boolean) => void;
  trashPicked: () => Promise<void>;
}

export function useTempDirs(opts: {
  rootPath: string;
  onChanged?: () => void;
  onDone?: () => Promise<void> | void;
}): TempDirsApi {
  const dispatch = useDispatch<AppDispatch>();
  const { rootPath, onChanged, onDone } = opts;

  const [dirs, setDirs] = useState<SpaceTempDirInfo[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const r = await fetchTempDirs();
      if (!r.ok) {
        setError(r.error ?? '读不到临时目录清单');
        setDirs([]);
        return;
      }
      setDirs(r.dirs);
      setPicked((prev) =>
        new Set([...prev].filter((d) => r.dirs.some((x) => x.dir === d && x.exists))),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const existing = useMemo(() => dirs.filter((d) => d.exists), [dirs]);
  const pickedDirs = useMemo(() => existing.filter((d) => picked.has(d.dir)), [existing, picked]);
  const totalBytes = useMemo(() => pickedDirs.reduce((n, d) => n + d.sizeBytes, 0), [pickedDirs]);
  const totalFiles = useMemo(() => pickedDirs.reduce((n, d) => n + d.fileCount, 0), [pickedDirs]);

  const toggle = useCallback((dir: string) => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(dir)) next.delete(dir);
      else next.add(dir);
      return next;
    });
  }, []);

  const pickAll = useCallback(() => {
    setPicked(new Set(existing.map((d) => d.dir)));
  }, [existing]);

  const pickAllSafe = useCallback(() => {
    setPicked(new Set(existing.filter((d) => d.protectedCount === 0).map((d) => d.dir)));
  }, [existing]);

  const clearPicked = useCallback(() => setPicked(new Set()), []);

  const trashPicked = useCallback(async () => {
    if (pickedDirs.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      // ⭐ 单一删除机制：目录整棵进 `.trash/`（30 天可还原）
      await dispatch(deleteFiles({ rootPath, paths: pickedDirs.map((d) => d.dir) })).unwrap();
      setNotice(
        `已把 ${pickedDirs.length} 个临时目录（共 ${totalFiles} 个文件、${formatBytes(totalBytes)}）移入垃圾箱，30 天内可还原`,
      );
      setPicked(new Set());
      setConfirming(false);
      onChanged?.();
      await onDone?.();
      await reload();
    } catch (err) {
      setError(typeof err === 'string' ? err : err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [dispatch, rootPath, pickedDirs, totalFiles, totalBytes, onChanged, onDone, reload]);

  return {
    dirs,
    existing,
    picked,
    pickedDirs,
    totalFiles,
    totalBytes,
    loading,
    busy,
    confirming,
    error,
    notice,
    reload,
    toggle,
    pickAll,
    pickAllSafe,
    clearPicked,
    setConfirming,
    trashPicked,
  };
}
