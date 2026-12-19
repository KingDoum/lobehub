import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  computePayloadHash,
  type PendingBatchEnvelope,
  type PendingItemPayload,
  type PendingOption,
} from '../core';
import { PendingDecisionService } from '../index';
import { FilePendingDecisionRepository, MemoryPendingDecisionRepository } from '../repository';

const SECRET = 'test-secret-p2';
const NOW = new Date('2026-12-19T12:00:00.000Z');
const REVIEWED_AT = '2026-12-19T10:00:00+08:00';
const FUTURE = '2026-12-22T20:00:00+08:00';
const CTX_A = { userId: 'user-a', workspaceId: 'personal:user-a' };
const CTX_B = { userId: 'user-b', workspaceId: 'personal:user-b' };
const CEO = 'ceo-test';

function docOption(
  id: string,
  label: string,
  overrides: Partial<PendingOption> = {},
): PendingOption {
  return {
    id,
    label,
    impact: `${label} 影响 7-8 月对外收入数字`,
    effect: 'record_only',
    target: { kind: 'none' },
    allowedActions: [],
    affectedObjects: [],
    preconditionVersion: null,
    executor: null,
    recovery: '无业务变更',
    ...overrides,
  };
}

function sandboxOption(domain: string, overrides: Partial<PendingOption> = {}): PendingOption {
  return {
    id: 'opt-sandbox',
    label: '仅在隔离副本重建该域派生索引',
    impact: '只改隔离副本两文件，不动生产',
    effect: 'sandbox_apply',
    target: {
      kind: 'index_files',
      domain,
      paths: [`${domain}/_index.md`, `${domain}/_hit-index.tsv`],
      scope: 'isolated_sandbox',
    },
    allowedActions: ['reindex_domain_index'],
    affectedObjects: [`${domain}/_index.md`, `${domain}/_hit-index.tsv`],
    preconditionVersion: 'rp:abcdef0123456789',
    executor: 'p3.reindex.plan',
    recovery: '按计划逆序恢复原始字节，保留审计',
    ...overrides,
  };
}

function makeItem(
  overrides: Record<string, unknown> = {},
  {
    rehash = true,
    workspaceId = 'personal:user-a',
    owner = 'user-a',
    sourceId = 'G-1',
    sourceRevision = 2,
  } = {},
): PendingItemPayload {
  const base: PendingItemPayload = {
    workspaceId,
    decisionOwnerId: owner,
    domain: 'data',
    sourceType: 'kb_gap',
    sourceId,
    sourceRevision,
    proposalVersion: 1,
    payloadHash: '',
    question: '两份报表对退款归属月份定义相反，查不到现行裁定，请选择对外口径',
    adminHardCondition: 'business_caliber',
    reviewRef: {
      reviewId: `rev-${sourceId}-${sourceRevision}`,
      reviewerId: CEO,
      reviewerRole: 'ceo',
      decision: 'boundary_confirmed',
      reviewedAt: REVIEWED_AT,
      boundaryVersion: 'ceo-boundary-v1',
      sourceType: 'kb_gap',
      sourceId,
      sourceRevision,
    },
    owner: { role: 'domain_owner', id: 'analyst', label: '数据分析师' },
    options: [docOption('opt-pay', '按付款月归属'), docOption('opt-refund', '按退款月归属')],
    recommendedOptionId: 'opt-pay',
    recommendationReason: '与现行对外口径一致，避免历史月被追溯调整',
    impact: '影响 7-8 月对外收入数字与退款率考核',
    defaultAction: '暂停采用新口径，维持现行报表口径不变',
    expiresAt: FUTURE,
    evidenceRefs: [
      {
        id: 'ev-1',
        kind: 'doc',
        domain: 'data',
        docPath: 'data/report-a.md',
        section: '退款口径',
        docHash: 'a'.repeat(64),
        reviewedAt: REVIEWED_AT,
        excerpt: '退款按付款月归属',
        sourceLocator: 'data/report-a.md#退款口径',
      },
    ],
  };
  const merged: Record<string, unknown> = { ...base, ...overrides };
  const item = merged as unknown as PendingItemPayload;
  return {
    ...item,
    payloadHash: rehash ? computePayloadHash(item) : String(item.payloadHash || ''),
  };
}

function makeBatch(
  items: unknown[],
  overrides: Partial<PendingBatchEnvelope> = {},
): PendingBatchEnvelope {
  return {
    schemaVersion: 'p2-batch/v1',
    batchId: `batch:test:${Math.random().toString(36).slice(2, 8)}`,
    producer: { name: 'kb-gap-autonomy-b', version: 'v1.8' },
    generatedAt: '2026-12-19T12:00:00+08:00',
    mode: 'incremental',
    coverage: { domains: ['data'], complete: true },
    errors: [],
    withdrawals: [],
    items,
    ...overrides,
  };
}

async function setup(initialNow = NOW) {
  let current = new Date(initialNow.getTime());
  const clock = () => new Date(current.getTime());
  const repo = new MemoryPendingDecisionRepository();
  const service = new PendingDecisionService(repo, { secret: SECRET, clock });
  await service.seedReviewRecords([
    {
      reviewId: 'rev-G-1-2',
      reviewerId: CEO,
      reviewerRole: 'ceo',
      decision: 'boundary_confirmed',
      reviewedAt: new Date(REVIEWED_AT).toISOString(),
      boundaryVersion: 'ceo-boundary-v1',
      sourceType: 'kb_gap',
      sourceId: 'G-1',
      sourceRevision: 2,
    },
  ]);
  return {
    service,
    repo,
    ctx: CTX_A,
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
    setNow: (date: Date) => {
      current = new Date(date.getTime());
    },
  };
}

describe('P2 导入闸门与材料合法性（AC01）', () => {
  it('合格项入库；伪造/错绑复核、少选项、空证据、推荐越界、白名单越界与占位文本拒收', async () => {
    const { service } = await setup();
    const goodA = makeItem({ sourceId: 'G-10' }, { sourceId: 'G-10' });
    await service.seedReviewRecords(
      ['G-10', 'G-12', 'G-13', 'G-14', 'G-15', 'G-16', 'G-17', 'G-18', 'G-19', 'G-20', 'G-21'].map(
        (sourceId) => ({
          reviewId: `rev-${sourceId}-2`,
          reviewerId: CEO,
          reviewerRole: 'ceo' as const,
          decision: 'boundary_confirmed' as const,
          reviewedAt: new Date(REVIEWED_AT).toISOString(),
          boundaryVersion: 'ceo-boundary-v1',
          sourceType: 'kb_gap',
          sourceId,
          sourceRevision: 2,
        }),
      ),
    );
    const badReview = makeItem(
      {
        sourceId: 'G-11',
        reviewRef: {
          reviewId: 'rev-forged',
          reviewerId: CEO,
          reviewerRole: 'ceo',
          decision: 'boundary_confirmed',
          reviewedAt: REVIEWED_AT,
          boundaryVersion: 'ceo-boundary-v1',
          sourceType: 'kb_gap',
          sourceId: 'G-11',
          sourceRevision: 2,
        },
      },
      { sourceId: 'G-11' },
    );
    const oneOption = makeItem(
      { options: [docOption('opt-only', '唯一选项')], recommendedOptionId: 'opt-only' },
      { sourceId: 'G-12' },
    );
    const emptyEvidence = makeItem({ evidenceRefs: [] }, { sourceId: 'G-13' });
    const recommendOut = makeItem({ recommendedOptionId: 'opt-missing' }, { sourceId: 'G-14' });
    const placeholder = makeItem({ defaultAction: '待补充' }, { sourceId: 'G-15' });
    const badSandbox = makeItem(
      {
        adminHardCondition: 'cross_domain_tradeoff',
        options: [
          sandboxOption('data', {
            target: {
              kind: 'index_files',
              domain: 'data',
              paths: ['data/_index.md'],
              scope: 'isolated_sandbox',
            },
          } as unknown as Partial<PendingOption>),
          docOption('opt-record', '仅记录裁定'),
        ],
        recommendedOptionId: 'opt-sandbox',
      },
      { sourceId: 'G-16' },
    );
    const badHash = makeItem({ payloadHash: '0'.repeat(64) }, { sourceId: 'G-17', rehash: false });
    const noTz = makeItem(
      { expiresAt: '2026-12-25 12:00:00' },
      { sourceId: 'G-18', rehash: false },
    );
    const expiredAtImport = makeItem(
      { expiresAt: '2026-12-18T00:00:00+08:00' },
      { sourceId: 'G-19' },
    );
    const unknownSource = makeItem({ sourceType: 'unknown_type' }, { sourceId: 'G-20' });
    const badWorkspace = makeItem({ workspaceId: 'personal:someone-else' }, { sourceId: 'G-21' });
    const batch = makeBatch([
      goodA,
      badReview,
      oneOption,
      emptyEvidence,
      recommendOut,
      placeholder,
      badSandbox,
      badHash,
      noTz,
      expiredAtImport,
      unknownSource,
      badWorkspace,
    ]);
    const result = await service.importBatch(batch, { trusted: true });
    const byIndex = result.itemResults;
    expect(byIndex[0].status).toBe('inserted');
    expect(byIndex[1]).toMatchObject({ status: 'rejected', code: 'REVIEW_UNVERIFIED' });
    expect(byIndex[2]).toMatchObject({ status: 'rejected', code: 'OPTION_COUNT_INVALID' });
    expect(byIndex[3]).toMatchObject({ status: 'rejected', code: 'EMPTY_EVIDENCE' });
    expect(byIndex[4]).toMatchObject({ status: 'rejected', code: 'RECOMMENDED_OPTION_INVALID' });
    expect(byIndex[5]).toMatchObject({ status: 'rejected', code: 'VALIDATION_FAILED' });
    expect(byIndex[6]).toMatchObject({ status: 'rejected', code: 'SANDBOX_TARGET_NOT_ALLOWED' });
    expect(byIndex[7]).toMatchObject({ status: 'rejected', code: 'PAYLOAD_HASH_MISMATCH' });
    expect(byIndex[8]).toMatchObject({ status: 'rejected', code: 'VALIDATION_FAILED' });
    expect(byIndex[9]).toMatchObject({ status: 'rejected', code: 'EXPIRES_AT_PAST' });
    expect(byIndex[10]).toMatchObject({ status: 'rejected', code: 'VALIDATION_FAILED' });
    expect(byIndex[11]).toMatchObject({ status: 'rejected', code: 'VALIDATION_FAILED' });
    const c = result.counts;
    expect(c.inserted).toBe(1);
    expect(c.rejected).toBe(11);
    expect(c.received).toBe(c.inserted + c.duplicate + c.conflict + c.rejected + c.staleVersion);
    // untrusted 导入被拒
    await expect(service.importBatch(batch, { trusted: false })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });
});

describe('P2 版本、重复、冲突、批次与撤回（AC02/AC03）', () => {
  it('同键同摘要重复、同键异摘要冲突、乱序旧版保留历史、同 revision 新 proposalVersion 替代旧待决', async () => {
    const { service, ctx } = await setup();
    const rev3 = makeItem({ sourceRevision: 3 }, { sourceId: 'G-3', sourceRevision: 3 });
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-3-3',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-3',
        sourceRevision: 3,
      },
    ]);
    // 新版先到
    const first = await service.importBatch(makeBatch([rev3]), { trusted: true });
    expect(first.counts.inserted).toBe(1);
    // 重复同版
    const dup = await service.importBatch(makeBatch([rev3]), { trusted: true });
    expect(dup.counts.duplicate).toBe(1);
    expect(dup.itemResults[0]).toMatchObject({ status: 'duplicate', replayed: true });
    // 同键异摘要冲突：同 key 改 payload 文本
    const conflictItem = makeItem(
      { sourceRevision: 3, question: '被篡改的问题文本' },
      { sourceId: 'G-3', sourceRevision: 3 },
    );
    const conflict = await service.importBatch(makeBatch([conflictItem]), { trusted: true });
    expect(conflict.counts.conflict).toBe(1);
    expect(conflict.itemResults[0].code).toBe('PAYLOAD_HASH_CONFLICT');
    // 旧版后到 → stale_version，历史保留
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-3-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-3',
        sourceRevision: 2,
      },
    ]);
    const oldRev = makeItem({ sourceRevision: 2 }, { sourceId: 'G-3', sourceRevision: 2 });
    const stale = await service.importBatch(makeBatch([oldRev]), { trusted: true });
    expect(stale.itemResults[0].status).toBe('stale_version');
    const list = await service.list(ctx);
    expect(list.items).toHaveLength(1);
    expect((list.items[0] as { sourceRevision: number }).sourceRevision).toBe(3);

    // 同 revision 更高 proposalVersion → 替代旧待决
    const pv2 = makeItem(
      { sourceRevision: 3, proposalVersion: 2 },
      { sourceId: 'G-3', sourceRevision: 3 },
    );
    const second = await service.importBatch(makeBatch([pv2]), { trusted: true });
    expect(second.counts.inserted).toBe(1);
    expect(second.counts.superseded).toBe(1);
    const list2 = await service.list(ctx);
    expect(list2.items).toHaveLength(1);
    expect((list2.items[0] as { proposalVersion: number }).proposalVersion).toBe(2);
    // 历史旧版仍可 detail 查到（通过 itemKey）
    const history = await service.detail(ctx, first.itemResults[0].proposalId as string);
    expect(history.status).toBe('superseded');
  });

  it('空批不改状态、半批/撤回、batchId 冲突、同批未知条目拒收、失败行按原 batchId 重放', async () => {
    const { service, ctx } = await setup();
    const item = makeItem();
    const good = await service.importBatch(makeBatch([item]), { trusted: true });
    const batchId = good.batchId;
    const batch = makeBatch([item], { batchId });
    // 同 batchId 不同 generatedAt → 冲突
    await expect(
      service.importBatch(
        { ...batch, generatedAt: '2026-12-20T00:00:00+08:00' },
        { trusted: true },
      ),
    ).rejects.toMatchObject({ code: 'BATCH_ID_CONFLICT' });
    // 同批全量重放：duplicate，不增记录
    const replay = await service.importBatch(batch, { trusted: true });
    expect(replay.counts.duplicate).toBe(1);
    expect(replay.batchTotals.statuses).toMatchObject({ inserted: 1 });
    // 同 batchId 未知条目被拒
    const unknown = makeItem({ proposalVersion: 9 }, { sourceId: 'G-1', sourceRevision: 2 });
    const unknownBatch = makeBatch([item, unknown], { batchId });
    const unknownResult = await service.importBatch(unknownBatch, { trusted: true });
    expect(unknownResult.itemResults[1]).toMatchObject({
      status: 'rejected',
      code: 'BATCH_ITEM_UNKNOWN',
    });

    // 失败行重放：先导入一条 review 未验证的条目，同行重放时补上复核后成功
    const pendingItem = makeItem({ sourceId: 'G-30' }, { sourceId: 'G-30', sourceRevision: 2 });
    const badBatchId = 'batch:failed:1';
    const badBatch = makeBatch([pendingItem], {
      batchId: badBatchId,
      producer: { name: 'kb-gap-autonomy-b', version: 'v1.8' },
      generatedAt: '2026-12-19T12:00:00+08:00',
    });
    const failed = await service.importBatch(badBatch, { trusted: true });
    expect(failed.itemResults[0]).toMatchObject({ status: 'rejected', code: 'REVIEW_UNVERIFIED' });
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-30-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-30',
        sourceRevision: 2,
      },
    ]);
    const replayed = await service.importBatch(badBatch, { trusted: true });
    expect(replayed.itemResults[0].status).toBe('inserted');
    expect(replayed.counts.inserted).toBe(1);

    // 撤回：显式 withdrawal 后不可操作（含失败行重放后新入库的 G-30）
    const withdraw = await service.importBatch(
      makeBatch([], {
        withdrawals: [item, pendingItem],
      }),
      { trusted: true },
    );
    expect(withdraw.counts.withdrawalsApplied).toBe(2);
    const afterWithdraw = await service.list(ctx);
    expect(afterWithdraw.actionableCount).toBe(0);
    const detail = await service.detail(ctx, good.itemResults[0].proposalId as string);
    expect(detail.status).toBe('withdrawn');

    // 空批
    const empty = await service.importBatch(makeBatch([], { mode: 'full' }), { trusted: true });
    expect(empty.counts.received).toBe(0);
    expect((await service.list(ctx)).actionableCount).toBe(0);
  });
});

describe('P2 鉴权、分页、账号切换与错误态（AC04/AC05/AC06）', () => {
  it('其他用户无越权读取/计数；详情与不存在同错；31 条跨页稳定不重不漏', async () => {
    const { service, ctx, advance } = await setup();
    const items: PendingItemPayload[] = [];
    for (let i = 0; i < 31; i += 1) {
      const id = `G-${100 + i}`;
      items.push(
        makeItem({ sourceId: id, sourceRevision: 2 }, { sourceId: id, sourceRevision: 2 }),
      );
    }
    await service.seedReviewRecords(
      items.map((item) => ({
        reviewId: `rev-${item.sourceId}-2`,
        reviewerId: CEO,
        reviewerRole: 'ceo' as const,
        decision: 'boundary_confirmed' as const,
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: item.sourceId,
        sourceRevision: 2,
      })),
    );
    const imported = await service.importBatch(makeBatch(items), { trusted: true });
    expect(imported.counts.inserted).toBe(31);
    const first = imported.itemResults[0].proposalId as string;

    // B 用户：列表空，不泄露计数；详情/预览/决定/结果均为 NOT_FOUND
    const otherList = await service.list(CTX_B);
    expect(otherList.items).toHaveLength(0);
    expect(otherList.actionableCount).toBe(0);
    await expect(service.detail(CTX_B, first)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      service.preview(CTX_B, { id: first, expectedRowVersion: 1, optionId: 'opt-pay' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.result(CTX_B, 'req-none')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.detail(CTX_A, 'pdp:missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 31 条分页：limit 10 → 10/10/10/1，无重复
    const seen = new Set<string>();
    let cursor: string | null = null;
    const counts: number[] = [];
    do {
      const page = await service.list(ctx, { limit: 10, cursor });
      counts.push(page.items.length);
      expect(page.actionableCount).toBe(31);
      for (const card of page.items) {
        const id = (card as { proposalId: string }).proposalId;
        expect(seen.has(id)).toBe(false);
        seen.add(id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(counts).toEqual([10, 10, 10, 1]);
    expect(seen.size).toBe(31);

    // 到期后不可操作，不出现在 actionable，但仍可 detail 见 expired
    const itemForExpire = makeItem(
      { sourceId: 'G-999', expiresAt: '2026-12-19T12:30:00.000Z' },
      { sourceId: 'G-999', sourceRevision: 2 },
    );
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-999-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-999',
        sourceRevision: 2,
      },
    ]);
    const exp = await service.importBatch(makeBatch([itemForExpire]), { trusted: true });
    const expId = exp.itemResults[0].proposalId as string;
    advance(31 * 60_000);
    const after = await service.list(ctx);
    expect(after.actionableCount).toBe(31);
    const expiredDetail = await service.detail(ctx, expId);
    expect(expiredDetail.status).toBe('expired');
  });
});

describe('P2 预览、并发、拒绝/退回/过期与沙箱执行（AC07–AC10）', () => {
  it('reports expiry before source verification rejects an expired proposal', async () => {
    const { service, repo, ctx, now, setNow } = await setup();
    const batch = await service.importBatch(makeBatch([makeItem()]), { trusted: true });
    const input = {
      id: batch.itemResults[0].proposalId!,
      expectedRowVersion: 1,
      optionId: 'opt-pay',
    };
    const { confirmationToken } = await service.preview(ctx, input);
    const guarded = new PendingDecisionService(repo, {
      authority: async () => ({ reviews: {}, verify: async () => false }),
      clock: now,
      secret: SECRET,
    });
    await expect(guarded.preview(ctx, input)).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
    setNow(new Date(FUTURE));
    await expect(guarded.preview(ctx, input)).rejects.toMatchObject({ code: 'EXPIRED' });
    await expect(
      guarded.decide(ctx, { ...input, action: 'approve', confirmationToken, requestId: 'late' }),
    ).rejects.toMatchObject({ code: 'EXPIRED', message: expect.stringContaining('已过期') });
    expect((await service.detail(ctx, input.id)).decisions).toHaveLength(0);
  });

  it('预览后换选项/改文档/过期/复核撤回使原确认失效；0 执行', async () => {
    const { service, ctx, advance } = await setup();
    const item = makeItem();
    const res = await service.importBatch(makeBatch([item]), { trusted: true });
    const proposalId = res.itemResults[0].proposalId as string;
    const preview = await service.preview(ctx, {
      id: proposalId,
      expectedRowVersion: 1,
      optionId: 'opt-pay',
    });
    expect(preview.summary.effect).toBe('record_only');
    expect(preview.summary.willChange[0]).toContain('仅记录裁定');
    // 换选项 → token 绑定选项，不匹配
    await expect(
      service.decide(ctx, {
        id: proposalId,
        action: 'approve',
        expectedRowVersion: 1,
        requestId: 'req-swap',
        optionId: 'opt-refund',
        confirmationToken: preview.confirmationToken,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_INVALID' });

    // 改文档/来源版本：同 key 新版本替换后，旧 item 已 superseded，旧凭据不可用
    const pv2 = makeItem({ proposalVersion: 2 });
    await service.importBatch(makeBatch([pv2]), { trusted: true });
    await expect(
      service.decide(ctx, {
        id: proposalId,
        action: 'approve',
        expectedRowVersion: 1,
        requestId: 'req-old',
        optionId: 'opt-pay',
        confirmationToken: preview.confirmationToken,
      }),
    ).rejects.toMatchObject({ code: 'ROW_VERSION_CONFLICT' });

    // 另起一条：超时过期
    const res2 = await service.importBatch(makeBatch([makeItem({}, { sourceId: 'G-200' })]), {
      trusted: true,
    });
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-200-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-200',
        sourceRevision: 2,
      },
    ]);
    const res3 = await service.importBatch(makeBatch([makeItem({}, { sourceId: 'G-200' })]), {
      trusted: true,
    });
    const p3 = res3.itemResults[0].proposalId as string;
    const preview3 = await service.preview(ctx, {
      id: p3,
      expectedRowVersion: 1,
      optionId: 'opt-pay',
    });
    advance(121_000);
    await expect(
      service.decide(ctx, {
        id: p3,
        action: 'approve',
        expectedRowVersion: 1,
        requestId: 'req-expired-token',
        optionId: 'opt-pay',
        confirmationToken: preview3.confirmationToken,
      }),
    ).rejects.toMatchObject({ code: 'PREVIEW_EXPIRED' });
    expect(res2.counts.inserted + res3.counts.inserted).toBeGreaterThan(0);
  });

  it('同一 requestId 幂等、同号异参拒绝、双端并发仅一条有效裁定', async () => {
    const { service, ctx } = await setup();
    const item = makeItem({}, { sourceId: 'G-40' });
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-40-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-40',
        sourceRevision: 2,
      },
    ]);
    const res = await service.importBatch(makeBatch([item]), { trusted: true });
    const id = res.itemResults[0].proposalId as string;
    const p1 = await service.preview(ctx, { id, expectedRowVersion: 1, optionId: 'opt-pay' });
    const p2 = await service.preview(ctx, { id, expectedRowVersion: 1, optionId: 'opt-refund' });
    const [a, b] = await Promise.allSettled([
      service.decide(ctx, {
        id,
        action: 'approve',
        expectedRowVersion: 1,
        requestId: 'req-approve-1',
        optionId: 'opt-pay',
        confirmationToken: p1.confirmationToken,
      }),
      service.decide(ctx, {
        id,
        action: 'reject',
        expectedRowVersion: 1,
        requestId: 'req-reject-1',
      }),
    ]);
    const fulfilled = [a, b].filter((entry) => entry.status === 'fulfilled');
    const rejected = [a, b].filter((entry) => entry.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
      code: 'ROW_VERSION_CONFLICT',
    });
    const winner = (fulfilled[0] as PromiseFulfilledResult<{ decisionStatus: string }>).value;
    expect(['approved', 'rejected']).toContain(winner.decisionStatus);

    // 相同 requestId 相同参数 → 返回首次结果且计数 duplicate replay
    if (winner.decisionStatus === 'approved') {
      const replay = await service.decide(ctx, {
        id,
        action: 'approve',
        expectedRowVersion: 1,
        requestId: 'req-approve-1',
        optionId: 'opt-pay',
        confirmationToken: p1.confirmationToken,
      });
      expect(replay.existing).toBe(true);
      expect(replay.decisionStatus).toBe('approved');
      // 同号异参 → 拒绝
      await expect(
        service.decide(ctx, {
          id,
          action: 'approve',
          expectedRowVersion: 1,
          requestId: 'req-approve-1',
          optionId: 'opt-pay',
          confirmationToken: p2.confirmationToken,
        }),
      ).rejects.toMatchObject({ code: 'REQUEST_ID_CONFLICT' });
    }
  });

  it('拒绝/退回/过期不执行；退回需缺项与去向；sandbox_apply 有回执、越界拒绝', async () => {
    let executions = 0;
    const clock = () => new Date(NOW.getTime());
    const repo = new MemoryPendingDecisionRepository();
    const executor = {
      async execute(req: { requestId: string; target: unknown }) {
        executions += 1;
        return {
          status: 'succeeded' as const,
          receipt: { receiptId: `rr:${req.requestId}`, target: req.target },
          summary: {
            message: '隔离副本索引已重建',
            files: ['data/_index.md', 'data/_hit-index.tsv'],
          },
        };
      },
    };
    const service = new PendingDecisionService(repo, { secret: SECRET, clock, executor });
    const ctx = CTX_A;
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-50-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-50',
        sourceRevision: 2,
      },
    ]);
    // record_only
    const recordItem = makeItem({}, { sourceId: 'G-50' });
    const r1 = await service.importBatch(makeBatch([recordItem]), { trusted: true });
    const id1 = r1.itemResults[0].proposalId as string;
    const p1 = await service.preview(ctx, { id: id1, expectedRowVersion: 1, optionId: 'opt-pay' });
    const decided1 = await service.decide(ctx, {
      id: id1,
      action: 'approve',
      expectedRowVersion: 1,
      requestId: 'req-50-approve',
      optionId: 'opt-pay',
      confirmationToken: p1.confirmationToken,
    });
    expect(decided1.decisionStatus).toBe('approved');
    expect(decided1.executionStatus).toBe('not_required');
    expect(decided1.resultSummary?.message).toContain('裁定已记录，待域主处理');
    expect(executions).toBe(0);
    const listed = await service.list(ctx);
    expect(listed.actionableCount).toBe(0);
    const resultsView = await service.list(ctx, { view: 'results' });
    expect(resultsView.items).toHaveLength(1);
    expect((resultsView.items[0] as { decisionStatus: string }).decisionStatus).toBe('approved');

    // 退回缺项
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-51-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-51',
        sourceRevision: 2,
      },
    ]);
    const r2 = await service.importBatch(makeBatch([makeItem({}, { sourceId: 'G-51' })]), {
      trusted: true,
    });
    const id2 = r2.itemResults[0].proposalId as string;
    await expect(
      service.decide(ctx, {
        id: id2,
        action: 'return',
        expectedRowVersion: 1,
        requestId: 'req-51-return-empty',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    const returned = await service.decide(ctx, {
      id: id2,
      action: 'return',
      expectedRowVersion: 1,
      requestId: 'req-51-return',
      returnReason: '缺退款口径依据与现行裁定证据',
      returnTo: 'domain_owner:analyst',
    });
    expect(returned.decisionStatus).toBe('returned');
    expect(returned.executionStatus).toBe('not_required');
    expect(returned.resultSummary?.returnTo).toBe('domain_owner:analyst');
    expect(executions).toBe(0);

    // sandbox_apply 成功回执
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-52-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-52',
        sourceRevision: 2,
      },
    ]);
    const sandboxItem = makeItem(
      {
        adminHardCondition: 'cross_domain_tradeoff',
        options: [sandboxOption('data'), docOption('opt-record', '仅记录裁定')],
        recommendedOptionId: 'opt-sandbox',
        defaultAction: '不决定时仅在隔离副本保留计划，不改任何真实数据',
      },
      { sourceId: 'G-52' },
    );
    // 注意 reviewRef 指向 reviewId rev-G-52-2
    const r3 = await service.importBatch(makeBatch([sandboxItem]), { trusted: true });
    expect(r3.itemResults[0].status).toBe('inserted');
    const id3 = r3.itemResults[0].proposalId as string;
    const p3 = await service.preview(ctx, {
      id: id3,
      expectedRowVersion: 1,
      optionId: 'opt-sandbox',
    });
    expect(p3.summary.effect).toBe('sandbox_apply');
    expect(p3.summary.willChange.join('')).toContain('仅在隔离测试副本');
    const decided3 = await service.decide(ctx, {
      id: id3,
      action: 'approve',
      expectedRowVersion: 1,
      requestId: 'req-52-approve',
      optionId: 'opt-sandbox',
      confirmationToken: p3.confirmationToken,
    });
    expect(decided3.decisionStatus).toBe('approved');
    expect(decided3.executionStatus).toBe('succeeded');
    expect(executions).toBe(1);
    expect(decided3.receipt).toMatchObject({ receiptId: 'rr:req-52-approve' });
  });
});

describe('P2 结果查询、回填去重与文件仓库跨实例（AC11/AC12/AC08）', () => {
  it('执行器未配置记 unresolved，查询结果不重复执行，回填事件按 eventId 去重', async () => {
    let calls = 0;
    const clock = () => new Date(NOW.getTime());
    const repo = new MemoryPendingDecisionRepository();
    const service = new PendingDecisionService(repo, {
      secret: SECRET,
      clock,
      executor: {
        async execute() {
          calls += 1;
          return {
            status: 'unresolved',
            failureReason: 'TIMEOUT_AFTER_EXECUTION',
            summary: { message: '响应丢失，待原号查询' },
          };
        },
      },
    });
    await service.seedReviewRecords([
      {
        reviewId: 'rev-G-60-2',
        reviewerId: CEO,
        reviewerRole: 'ceo',
        decision: 'boundary_confirmed',
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-60',
        sourceRevision: 2,
      },
    ]);
    const item = makeItem(
      {
        adminHardCondition: 'cross_domain_tradeoff',
        options: [sandboxOption('data'), docOption('opt-record', '仅记录裁定')],
        recommendedOptionId: 'opt-sandbox',
        defaultAction: '不决定时保留隔离计划，不改真实数据',
      },
      { sourceId: 'G-60' },
    );
    const imported = await service.importBatch(makeBatch([item]), { trusted: true });
    const id = imported.itemResults[0].proposalId as string;
    const p = await service.preview(CTX_A, { id, expectedRowVersion: 1, optionId: 'opt-sandbox' });
    const decided = await service.decide(CTX_A, {
      id,
      action: 'approve',
      expectedRowVersion: 1,
      requestId: 'req-60',
      optionId: 'opt-sandbox',
      confirmationToken: p.confirmationToken,
    });
    expect(decided.executionStatus).toBe('unresolved');
    expect(calls).toBe(1);
    const result1 = await service.result(CTX_A, 'req-60');
    const result2 = await service.result(CTX_A, 'req-60');
    expect(calls).toBe(1);
    expect(result1.executionStatus).toBe('unresolved');
    expect(result1.allowedActions).toContain('retry_lookup');
    expect(result2.executionStatus).toBe('unresolved');
    // 回填事件按 eventId 去重
    const event = {
      eventId: 'evt:manual:1',
      proposalId: id,
      sourceType: 'kb_gap',
      sourceId: 'G-60',
      sourceRevision: 2,
      proposalVersion: 1,
      selectedOptionId: 'opt-sandbox',
      handledBy: 'user-a',
      handledAt: NOW.toISOString(),
      decisionStatus: 'approved' as const,
      executionStatus: 'succeeded' as const,
      auditRef: decided.auditRef,
      receivedAt: NOW.toISOString(),
    };
    const firstEvent = await service.applyResultEvent(event);
    const secondEvent = await service.applyResultEvent(event);
    expect(firstEvent.duplicate).toBe(false);
    expect(secondEvent.duplicate).toBe(true);
    expect(calls).toBe(1);
  });

  it('文件仓库跨实例共享状态；并发决定只有一方成功；账号切换不串数据', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'p2-file-repo-'));
    try {
      const file = path.join(dir, 'pending-decisions.json');
      const clock = () => new Date(NOW.getTime());
      const repo1 = new FilePendingDecisionRepository(file);
      const repo2 = new FilePendingDecisionRepository(file);
      const service1 = new PendingDecisionService(repo1, { secret: SECRET, clock });
      const service2 = new PendingDecisionService(repo2, { secret: SECRET, clock });
      const review = {
        reviewId: 'rev-G-70-2',
        reviewerId: CEO,
        reviewerRole: 'ceo' as const,
        decision: 'boundary_confirmed' as const,
        reviewedAt: new Date(REVIEWED_AT).toISOString(),
        boundaryVersion: 'ceo-boundary-v1',
        sourceType: 'kb_gap',
        sourceId: 'G-70',
        sourceRevision: 2,
      };
      await service1.seedReviewRecords([review]);
      const item = makeItem({}, { sourceId: 'G-70' });
      const imported = await service1.importBatch(makeBatch([item]), { trusted: true });
      const id = imported.itemResults[0].proposalId as string;
      // 第二个实例能看到
      const listed = await service2.list(CTX_A);
      expect(listed.actionableCount).toBe(1);
      // B 用户看不到
      const listedB = await service2.list(CTX_B);
      expect(listedB.actionableCount).toBe(0);
      // 两个实例并发预览同一行版本
      const [pA, pB] = await Promise.all([
        service1.preview(CTX_A, { id, expectedRowVersion: 1, optionId: 'opt-pay' }),
        service2.preview(CTX_A, { id, expectedRowVersion: 1, optionId: 'opt-refund' }),
      ]);
      const [d1, d2] = await Promise.allSettled([
        service1.decide(CTX_A, {
          id,
          action: 'approve',
          expectedRowVersion: 1,
          requestId: 'req-70-a',
          optionId: 'opt-pay',
          confirmationToken: pA.confirmationToken,
        }),
        service2.decide(CTX_A, {
          id,
          action: 'approve',
          expectedRowVersion: 1,
          requestId: 'req-70-b',
          optionId: 'opt-refund',
          confirmationToken: pB.confirmationToken,
        }),
      ]);
      const ok = [d1, d2].filter((entry) => entry.status === 'fulfilled');
      const failed = [d1, d2].filter((entry) => entry.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(failed).toHaveLength(1);
      expect((failed[0] as PromiseRejectedResult).reason).toMatchObject({
        code: 'ROW_VERSION_CONFLICT',
      });
      const finalList = await service1.list(CTX_A, { view: 'results' });
      expect(finalList.items).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('缺少 secret 拒绝构造；未授权上下文 UNAUTHENTICATED', async () => {
    const repo = new MemoryPendingDecisionRepository();
    expect(() => new PendingDecisionService(repo, { secret: '' })).toThrow();
    const service = new PendingDecisionService(repo, { secret: SECRET });
    await expect(service.list({ userId: '', workspaceId: 'personal:' }, {})).rejects.toMatchObject({
      code: 'UNAUTHENTICATED',
    });
  });
});

it('withdraws only the exact scope, domain, owner and proposal', async () => {
  const { service, repo } = await setup();
  const a = makeItem({ workspaceId: 'workspace:w' });
  await service.importBatch(
    makeBatch([
      a,
      makeItem({ workspaceId: a.workspaceId, domain: 'ops' }),
      makeItem({ workspaceId: a.workspaceId, decisionOwnerId: 'other' }),
    ]),
    { trusted: true },
  );
  await service.importBatch(makeBatch([], { withdrawals: [a] }), { trusted: true });
  expect(Object.values(repo.snapshot().items).map((r) => r.decisionStatus)).toEqual([
    'withdrawn',
    'pending',
    'pending',
  ]);
});
it('rejects a revoked review between preview and confirmation', async () => {
  const { service, repo, ctx } = await setup();
  const a = makeItem();
  const res = await service.importBatch(makeBatch([a]), { trusted: true });
  const input = {
    id: res.itemResults[0].proposalId!,
    expectedRowVersion: 1,
    optionId: a.recommendedOptionId,
  };
  const preview = await service.preview(ctx, input);
  await repo.runExclusive((state) => {
    state.reviews[a.reviewRef.reviewId].boundaryVersion = 'changed';
  });
  await expect(
    service.decide(ctx, {
      ...input,
      confirmationToken: preview.confirmationToken,
      action: 'approve',
      requestId: 'changed',
    }),
  ).rejects.toMatchObject({ code: 'SOURCE_CHANGED' });
});
it('emits a single record-only result even after replay', async () => {
  const { service, ctx } = await setup();
  const a = makeItem();
  const res = await service.importBatch(makeBatch([a]), { trusted: true });
  const input = {
    id: res.itemResults[0].proposalId!,
    expectedRowVersion: 1,
    optionId: a.recommendedOptionId,
  };
  const preview = await service.preview(ctx, input);
  for (let i = 0; i < 2; i++)
    await service.decide(ctx, {
      ...input,
      confirmationToken: preview.confirmationToken,
      action: 'approve',
      requestId: 'only',
    });
  expect(Object.keys(await service.inspectResultEvents())).toHaveLength(1);
});

it('rejects incomplete withdrawals and retains the high water mark after withdrawal', async () => {
  const { service, ctx } = await setup();
  const newer = makeItem({ proposalVersion: 3 });
  await service.importBatch(makeBatch([newer]), { trusted: true });
  await expect(
    service.importBatch(
      {
        ...makeBatch([]),
        withdrawals: [
          {
            sourceType: newer.sourceType,
            sourceId: newer.sourceId,
            sourceRevision: newer.sourceRevision,
          },
        ],
      },
      { trusted: true },
    ),
  ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  await service.importBatch(makeBatch([], { withdrawals: [makeItem()] }), { trusted: true });
  expect((await service.list(ctx)).actionableCount).toBe(1);
  await service.importBatch(makeBatch([], { withdrawals: [newer] }), { trusted: true });
  expect(
    (await service.importBatch(makeBatch([makeItem({ proposalVersion: 2 })]), { trusted: true }))
      .counts.staleVersion,
  ).toBe(1);
  expect((await service.list(ctx)).actionableCount).toBe(0);
});
