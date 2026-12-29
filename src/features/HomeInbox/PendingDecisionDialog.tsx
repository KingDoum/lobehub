import { Button, createModal, Flexbox, Text, TextArea, useModalContext } from '@lobehub/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCacheScope } from '@/libs/swr/useCacheScope';
import {
  type PendingDecisionDecideResult,
  type PendingDecisionDetail,
  type PendingDecisionPreview,
  pendingDecisionService,
} from '@/services/pendingDecision';

interface DialogProps {
  id: string;
  onChanged: () => void;
  scope: string;
  title: string;
}

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error ?? 'UNKNOWN');

const DialogBody = ({ id, onChanged, scope }: DialogProps) => {
  const { t } = useTranslation('home');
  const { close } = useModalContext();
  const activeScope = useCacheScope();
  const [detail, setDetail] = useState<PendingDecisionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [preview, setPreview] = useState<PendingDecisionPreview | null>(null);
  const [returnReason, setReturnReason] = useState('');
  const [rejectArmed, setRejectArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<PendingDecisionDecideResult | null>(null);
  // One request id per intent: retries reuse it so a lost response cannot double-execute.
  const [intentId, setIntentId] = useState<string | null>(null);

  useEffect(() => {
    if (scope !== activeScope) {
      close();
      return;
    }
    let cancelled = false;
    pendingDecisionService
      .detail(id)
      .then((result) => {
        if (cancelled) return;
        setDetail(result);
        setSelected(result.item.recommendedOptionId || result.item.options[0]?.id || null);
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [id, scope, activeScope, close]);

  const resetIntent = () => {
    setPreview(null);
    setRejectArmed(false);
    setIntentId(null);
  };

  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (scope !== activeScope) return null;
  if (!detail) {
    return (
      <Text type={error ? undefined : 'secondary'}>
        {error ?? t('inbox.pendingDecision.loading')}
      </Text>
    );
  }

  if (outcome) {
    const pending = ['unresolved', 'queued', 'running'].includes(outcome.executionStatus ?? '');
    return (
      <Flexbox gap={12}>
        <Text>
          {pending
            ? t('inbox.pendingDecision.unresolved')
            : outcome.executionStatus === 'failed'
              ? t('inbox.pendingDecision.state.failed')
              : outcome.executionStatus === 'succeeded'
                ? t('inbox.pendingDecision.state.succeeded')
                : t('inbox.pendingDecision.done')}
        </Text>
        <Text>{outcome.requestId}</Text>
        {outcome.receipt?.receiptId ? <Text>{String(outcome.receipt.receiptId)}</Text> : null}
        {pending && (
          <Button
            disabled={busy}
            onClick={() =>
              run(async () => {
                setOutcome(await pendingDecisionService.result(outcome.requestId));
                onChanged();
              })
            }
          >
            {t('inbox.pendingDecision.lookup')}
          </Button>
        )}
        {error && <Text>{error}</Text>}
        {outcome.failureReason ? <Text type="secondary">{outcome.failureReason}</Text> : null}
        <Flexbox horizontal justify="flex-end">
          <Button autoFocus onClick={close}>
            {t('inbox.pendingDecision.close')}
          </Button>
        </Flexbox>
      </Flexbox>
    );
  }

  const previewApprove = () =>
    run(async () => {
      if (!selected) return;
      const result = await pendingDecisionService.preview({
        expectedRowVersion: detail.rowVersion,
        id,
        optionId: selected,
      });
      setPreview(result);
    });

  const submit = (action: 'approve' | 'reject' | 'return') =>
    run(async () => {
      const requestId = intentId ?? crypto.randomUUID();
      setIntentId(requestId);
      const result = await pendingDecisionService.decide({
        action,
        confirmationToken: action === 'approve' ? preview?.confirmationToken : undefined,
        expectedRowVersion: detail.rowVersion,
        id,
        optionId: action === 'approve' ? (selected ?? undefined) : undefined,
        requestId,
        returnReason: action === 'return' ? returnReason.trim() : undefined,
      });
      setOutcome(result);
      setIntentId(null);
      onChanged();
    });

  return (
    <Flexbox gap={12}>
      <Text>{detail.item.question}</Text>
      <Text type="secondary">{detail.item.impact}</Text>
      <Text>{detail.item.recommendationReason}</Text>
      <Text>{detail.item.defaultAction}</Text>
      <Text>{detail.item.owner.label}</Text>
      {detail.item.evidenceRefs.map((ref) => (
        <Text key={ref.id} type="secondary">
          {ref.sourceLocator} · {ref.excerpt}
        </Text>
      ))}
      {detail.decisions.map((decision) => (
        <Button
          disabled={busy}
          key={decision.requestId}
          onClick={() =>
            run(async () => {
              setOutcome(await pendingDecisionService.result(decision.requestId));
              onChanged();
            })
          }
        >
          {t('inbox.pendingDecision.lookup')} · {decision.requestId}
        </Button>
      ))}
      {detail.status === 'pending' && (
        <>
          <Flexbox gap={6}>
            {detail.item.options.map((option) => (
              <Flexbox gap={4} key={option.id}>
                <Button
                  aria-pressed={selected === option.id}
                  disabled={busy}
                  onClick={() => {
                    setSelected(option.id);
                    resetIntent();
                  }}
                >
                  {selected === option.id ? '✓ ' : ''}
                  {option.label}
                </Button>
                <Text type="secondary">{option.impact}</Text>
              </Flexbox>
            ))}
          </Flexbox>

          {preview ? (
            <Flexbox gap={4}>
              <Text>
                {t('inbox.pendingDecision.willChange')}: {preview.summary.willChange.join('；')}
              </Text>
              <Text>
                {t('inbox.pendingDecision.unchanged')} · {preview.summary.willNotChange.join('、')}
              </Text>
              <Text type="secondary">
                {preview.summary.executor ?? detail.item.owner.label} · {preview.summary.recovery}
              </Text>
            </Flexbox>
          ) : null}

          <Flexbox horizontal gap={8} justify="flex-end">
            <Button disabled={busy || !selected || Boolean(preview)} onClick={previewApprove}>
              {t('inbox.pendingDecision.preview')}
            </Button>
            <Button disabled={busy || !preview} variant="primary" onClick={() => submit('approve')}>
              {t('inbox.pendingDecision.approve')}
            </Button>
          </Flexbox>

          <Flexbox horizontal align="center" gap={8} justify="flex-end">
            <Button
              disabled={busy}
              onClick={() => {
                if (rejectArmed) {
                  void submit('reject');
                  return;
                }
                resetIntent();
                setRejectArmed(true);
              }}
            >
              {rejectArmed
                ? t('inbox.pendingDecision.rejectConfirm')
                : t('inbox.pendingDecision.reject')}
            </Button>
          </Flexbox>

          <TextArea
            aria-label={t('inbox.pendingDecision.returnReason')}
            autoSize={{ maxRows: 4, minRows: 2 }}
            disabled={busy}
            placeholder={t('inbox.pendingDecision.returnReasonPlaceholder')}
            value={returnReason}
            onChange={(event) => {
              resetIntent();
              setReturnReason(event.target.value);
            }}
          />
          <Flexbox horizontal justify="flex-end">
            <Button disabled={busy || !returnReason.trim()} onClick={() => submit('return')}>
              {t('inbox.pendingDecision.return')}
            </Button>
          </Flexbox>
        </>
      )}
      {error ? <Text>{error}</Text> : null}
      {error && intentId && (
        <Button
          disabled={busy}
          onClick={() =>
            run(async () => {
              setOutcome(await pendingDecisionService.result(intentId));
              onChanged();
            })
          }
        >
          {t('inbox.pendingDecision.lookup')} · {intentId}
        </Button>
      )}
    </Flexbox>
  );
};

export const openPendingDecisionDialog = ({ id, onChanged, title, scope }: DialogProps) => {
  createModal({
    content: <DialogBody id={id} scope={scope} title={title} onChanged={onChanged} />,
    footer: null,
    title,
    width: 520,
  });
};
