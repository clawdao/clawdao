/**
 * Plan 24 — backfill `.clawdao/project.json` for legacy projects
 *
 * v1.0.30 之前创建的本地项目没有 project.json。Backfill 在用户首次进入
 * 「我的项目」Tab 时静默跑一遍，给每个没有元数据的本地项目生成最小
 * manifest。Backfill 只 sniff + 合并默认值，不调 LLM（避免在冷启动时
 * 触发 N 次 LLM 调用）。
 *
 * 性能：5 项目/批 + setTimeout 切批，单项目嗅探预算 3 秒。整体上限 30 秒。
 * 不阻塞 UI：调用方 fire-and-forget。
 */

import type { Project } from '../types';
import { projectMetaExists, writeProjectMeta } from './projectMeta';
import { sniffManifests, buildProjectMeta } from './manifestSniffer';

export interface BackfillReport {
  total: number;
  created: number;
  skipped: number;
  failed: number;
}

const BATCH_SIZE = 5;
const BATCH_DELAY_MS = 50;
const PER_PROJECT_TIMEOUT_MS = 3_000;
const OVERALL_BUDGET_MS = 30_000;

/** Wrap a promise with a timeout; reject when budget exceeded. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Run backfill on the given local projects. Returns a tally; the caller
 *  decides whether to surface it (we never toast — plan 23 decision). */
export async function backfillAllProjectMeta(projects: Project[]): Promise<BackfillReport> {
  const report: BackfillReport = { total: 0, created: 0, skipped: 0, failed: 0 };
  const start = performance.now();
  const eligible = projects.filter((p) => p.status === 'active' && !!p.path);

  for (let i = 0; i < eligible.length; i += BATCH_SIZE) {
    if (performance.now() - start > OVERALL_BUDGET_MS) break;

    const batch = eligible.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (project) => {
        report.total += 1;
        try {
          const exists = await withTimeout(
            projectMetaExists(project.path),
            PER_PROJECT_TIMEOUT_MS,
            `exists:${project.id}`,
          );
          if (exists) {
            report.skipped += 1;
            return;
          }

          const sniff = await withTimeout(
            sniffManifests(project.path),
            PER_PROJECT_TIMEOUT_MS,
            `sniff:${project.id}`,
          );

          const meta = buildProjectMeta(
            sniff,
            {
              description: project.description || sniff.meta.description,
              tags: project.tags?.length ? project.tags : sniff.meta.tags,
              author: project.author || sniff.meta.author,
              version: sniff.meta.version || project.version,
            },
          );

          const ok = await withTimeout(
            writeProjectMeta(project.path, meta),
            PER_PROJECT_TIMEOUT_MS,
            `write:${project.id}`,
          );
          if (ok) report.created += 1;
          else report.failed += 1;
        } catch (err) {
          report.failed += 1;
          console.warn('[backfill] project', project.id, 'failed:', err);
        }
      }),
    );

    if (i + BATCH_SIZE < eligible.length) {
      await sleep(BATCH_DELAY_MS);
    }
  }

  console.log(
    `[backfill] done — total=${report.total} created=${report.created} ` +
      `skipped=${report.skipped} failed=${report.failed} (${Math.round(performance.now() - start)}ms)`,
  );
  return report;
}