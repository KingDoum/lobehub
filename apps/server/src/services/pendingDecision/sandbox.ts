import { execFile } from 'node:child_process';
import { readFile, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import { promisify } from 'node:util';

import {
  DecisionError,
  type PendingItemPayload,
  type RequestContext,
  type ReviewRecord,
  sha256Text,
  validateItem,
} from './core';
import type { PendingDecisionExecutor } from './index';

interface Source extends Pick<
  PendingItemPayload,
  | 'workspaceId'
  | 'decisionOwnerId'
  | 'domain'
  | 'sourceType'
  | 'sourceId'
  | 'sourceRevision'
  | 'proposalVersion'
  | 'payloadHash'
> {
  reviewId: string;
}

// An operator-provisioned, private test directory. No upload/import endpoint can write authority.json.
export function sandboxOptions(context: RequestContext, directory: string, runner?: string) {
  const root = nodePath.resolve(directory);
  const checkRoot = async () => {
    const info = await stat(root);
    if (
      nodePath.dirname(root) !== (await realpath(tmpdir())) ||
      (await realpath(root)) !== root ||
      !info.isDirectory() ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid?.()
    )
      throw new DecisionError('FORBIDDEN', '隔离目录必须是当前用户私有临时目录');
  };
  const read = async (path: string) => {
    const file = nodePath.join(root, path);
    if (!file.startsWith(root + '/') || (await realpath(file)) !== file)
      throw new DecisionError('SOURCE_CHANGED', '隔离文件不可用');
    return readFile(file, 'utf8');
  };
  const authority = async (now: Date) => {
    await checkRoot();
    const data = JSON.parse(await read('authority.json')) as {
      reviews: ReviewRecord[];
      sources: Source[];
    };
    const reviews = Object.fromEntries(data.reviews.map((r) => [r.reviewId, r]));
    if (Object.keys(reviews).length !== data.reviews.length)
      throw new DecisionError('SOURCE_CHANGED', '复核记录重复');
    return {
      reviews,
      verify: async (item: PendingItemPayload) => {
        const matches = data.sources.filter(
          (s) =>
            s.workspaceId === context.workspaceId &&
            s.workspaceId === item.workspaceId &&
            s.domain === item.domain &&
            s.decisionOwnerId === item.decisionOwnerId &&
            s.sourceType === item.sourceType &&
            s.sourceId === item.sourceId,
        );
        const source = matches[0];
        if (
          matches.length !== 1 ||
          source.reviewId !== item.reviewRef.reviewId ||
          source.sourceRevision !== item.sourceRevision ||
          source.proposalVersion !== item.proposalVersion ||
          source.payloadHash !== item.payloadHash ||
          !validateItem(item, { reviews, now }).ok
        )
          return false;
        for (const ref of item.evidenceRefs) {
          if (ref.kind !== 'doc') continue;
          if (
            !ref.docPath ||
            !/^[^/\\]+\/[^/\\]+\.md$/u.test(ref.docPath) ||
            ref.docPath.startsWith('.') ||
            sha256Text(await read('knowledge/' + ref.docPath)) !== ref.docHash
          )
            return false;
        }
        return true;
      },
    };
  };
  const invoke = async (mode: 'apply' | 'lookup', key: string, domain: string, planId: string) => {
    await checkRoot();
    if (!runner || !nodePath.isAbsolute(runner))
      throw new DecisionError('FORBIDDEN', '未配置隔离执行器');
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [runner, root, mode, key, domain, planId],
      {
        timeout: 15000,
        env: {
          KB_ALLOWED_ROOTS: nodePath.join(root, 'knowledge'),
          NEXT_PUBLIC_DEVELOPER_DEBUG: '0',
          NEXT_PUBLIC_I18N_DEBUG: '0',
          NEXT_PUBLIC_I18N_DEBUG_BROWSER: '0',
          NEXT_PUBLIC_I18N_DEBUG_SERVER: '0',
          NODE_ENV: 'test',
        },
      },
    );
    return JSON.parse(stdout) as {
      applied: boolean;
      code?: string;
      receiptId?: string;
      planId: string;
      domain: string;
      requestKey: string;
    };
  };
  const executor: PendingDecisionExecutor | undefined = runner
    ? {
        async execute(request) {
          const plan = request.preconditionVersion;
          if (
            request.executor !== 'p3.reindex.plan' ||
            !plan ||
            request.workspaceId !== context.workspaceId ||
            request.decisionOwnerId !== context.userId
          )
            return { status: 'failed', failureReason: 'INVALID_PLAN' };
          const key = requestKey(context, request.requestId);
          const result = await invoke('apply', key, request.domain, plan);
          if (!result.applied)
            return { status: 'failed', failureReason: result.code || 'PLAN_REJECTED' };
          if (
            result.requestKey !== key ||
            result.domain !== request.domain ||
            result.planId !== plan ||
            !result.receiptId
          )
            return { status: 'unresolved' };
          return { status: 'succeeded', receipt: result };
        },
        async lookup(ctx, requestId, domain, plan) {
          const key = requestKey(ctx, requestId);
          const result = await invoke('lookup', key, domain, plan);
          return result.applied &&
            result.receiptId &&
            result.requestKey === key &&
            result.domain === domain &&
            result.planId === plan
            ? result
            : null;
        },
      }
    : undefined;
  return { authority, executor, scope: context.workspaceId };
}

const requestKey = (ctx: RequestContext, id: string) =>
  sha256Text(JSON.stringify([ctx.workspaceId, ctx.userId, id]));
