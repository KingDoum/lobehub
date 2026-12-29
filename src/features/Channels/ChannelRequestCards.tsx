import type {
  ChannelAgentAccessCard,
  ChannelConnectorRequest,
  ChannelDeviceGrantCard,
} from '@lobechat/types';
import { Button, Center, Flexbox, Icon, Tag, Text, toast } from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { type LucideIcon, Monitor, Plug, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { AddConnectorModal } from '@/features/Connectors';
import { MARKETPLACE_APPS_PATH } from '@/features/Marketplace/paths';
import { useWorkspaceAwareNavigate } from '@/features/Workspace/useWorkspaceAwareNavigate';
import { channelService } from '@/services/channel';
import { channelActions } from '@/store/channel';
import { useToolStore } from '@/store/tool';
import { connectorSelectors } from '@/store/tool/slices/connector';

import {
  agentAccessCardActions,
  connectorRequestConnected,
  deviceGrantCardActions,
} from './channelRequestCardActions';

const styles = stylex.create({
  actions: {
    alignItems: 'center',
    display: 'flex',
    flexShrink: 0,
    flexWrap: 'wrap',
    gap: 8,
  },
  card: {
    alignItems: { 'default': 'center', '@media (max-width: 680px)': 'flex-start' },
    backgroundColor: cssVar.colorBgContainer,
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 12,
    borderStyle: 'solid',
    borderWidth: 1,
    flexDirection: { 'default': 'row', '@media (max-width: 680px)': 'column' },
    gap: 12,
    padding: 12,
  },
  content: { minWidth: 0 },
  icon: {
    backgroundColor: cssVar.colorFillSecondary,
    borderRadius: 10,
    color: cssVar.colorTextSecondary,
    flexShrink: 0,
    height: 32,
    width: 32,
  },
});

const STATUS_KEYS = {
  approved: 'request.status.approved',
  expired: 'request.status.expired',
  pending: 'request.status.pending',
  rejected: 'request.status.rejected',
  revoked: 'request.status.revoked',
} as const;

const useCardAction = (channelId: string, threadId?: string | null) => {
  const { t } = useTranslation('channel');
  const [busy, setBusy] = useState(false);

  const run = async (
    execute: () => Promise<unknown>,
    successKey:
      | 'accessRequest.approved'
      | 'accessRequest.denied'
      | 'deviceGrant.approved'
      | 'deviceGrant.rejected'
      | 'deviceGrant.revoked',
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      await execute();
      try {
        await channelActions.refreshDetail({ channelId, threadId: threadId ?? undefined });
      } catch {
        // The decision committed. The Channel poll will reconcile a failed follow-up refresh.
      }
      toast.success(t(successKey));
    } catch {
      toast.error(t('actionFailed'));
    } finally {
      setBusy(false);
    }
  };

  return { busy, run };
};

const RequestCard = ({
  actions,
  description,
  icon,
  title,
}: {
  actions?: ReactNode;
  description?: ReactNode;
  icon: LucideIcon;
  title: string;
}) => (
  <Flexbox gap={4} {...stylex.props(styles.card)}>
    <Center {...stylex.props(styles.icon)}>
      <Icon icon={icon} />
    </Center>
    <Flexbox flex={1} gap={3} {...stylex.props(styles.content)}>
      <Text weight={500}>{title}</Text>
      {description && (
        <Text fontSize={12} style={{ overflowWrap: 'anywhere' }} type={'secondary'}>
          {description}
        </Text>
      )}
    </Flexbox>
    {actions && <div {...stylex.props(styles.actions)}>{actions}</div>}
  </Flexbox>
);

const StatusTag = ({ status }: { status: keyof typeof STATUS_KEYS }) => {
  const { t } = useTranslation('channel');
  return <Tag color={status === 'approved' ? 'success' : undefined}>{t(STATUS_KEYS[status])}</Tag>;
};

export const AgentAccessRequestCard = ({
  card,
  channelId,
  disabled,
  threadId,
}: {
  card: ChannelAgentAccessCard;
  channelId: string;
  disabled?: boolean;
  threadId?: string | null;
}) => {
  const { t } = useTranslation('channel');
  const { busy, run } = useCardAction(channelId, threadId);
  const actions = disabled ? [] : agentAccessCardActions(card.status);
  const requester = card.requesterName || t('request.someone');
  const agent = card.agentName || t('unnamedAgent');

  return (
    <RequestCard
      icon={UserRound}
      title={t('accessRequest.title', { agent, requester })}
      actions={
        actions.length > 0 ? (
          <>
            <Button
              disabled={busy}
              size={'small'}
              onClick={() =>
                void run(
                  () => channelService.decideAgentAccess(card.grantId, 'deny'),
                  'accessRequest.denied',
                )
              }
            >
              {t('accessRequest.deny')}
            </Button>
            <Button
              disabled={busy}
              loading={busy}
              size={'small'}
              variant={'primary'}
              onClick={() =>
                void run(
                  () => channelService.decideAgentAccess(card.grantId, 'approve'),
                  'accessRequest.approved',
                )
              }
            >
              {t('accessRequest.approve')}
            </Button>
          </>
        ) : (
          <StatusTag status={card.status} />
        )
      }
      description={t('accessRequest.detail', {
        agent,
        channel: card.channelTitle,
        requester,
      })}
    />
  );
};

export const DeviceGrantRequestCard = ({
  card,
  channelId,
  disabled,
  threadId,
}: {
  card: ChannelDeviceGrantCard;
  channelId: string;
  disabled?: boolean;
  threadId?: string | null;
}) => {
  const { t } = useTranslation('channel');
  const { busy, run } = useCardAction(channelId, threadId);
  const actions = disabled ? [] : deviceGrantCardActions(card.status);
  const requester = card.requesterName || t('request.someone');
  const agent = card.agentName || t('unnamedAgent');
  const device = card.deviceName || card.deviceId;

  return (
    <RequestCard
      icon={Monitor}
      title={t('deviceGrant.title', { agent, device, requester })}
      actions={
        actions.length > 0 ? (
          <>
            {actions.includes('reject') && (
              <Button
                disabled={busy}
                size={'small'}
                onClick={() =>
                  void run(
                    () => channelService.decideDeviceGrant(card.grantId, 'reject'),
                    'deviceGrant.rejected',
                  )
                }
              >
                {t('deviceGrant.reject')}
              </Button>
            )}
            {actions.includes('revoke') && (
              <Button
                disabled={busy}
                size={'small'}
                onClick={() =>
                  void run(
                    () => channelService.decideDeviceGrant(card.grantId, 'revoke'),
                    'deviceGrant.revoked',
                  )
                }
              >
                {t('deviceGrant.revoke')}
              </Button>
            )}
            {actions.includes('approve') && (
              <Button
                disabled={busy}
                loading={busy}
                size={'small'}
                variant={'primary'}
                onClick={() =>
                  void run(
                    () => channelService.decideDeviceGrant(card.grantId, 'approve'),
                    'deviceGrant.approved',
                  )
                }
              >
                {t('deviceGrant.approve')}
              </Button>
            )}
          </>
        ) : (
          <StatusTag status={card.status} />
        )
      }
      description={t('deviceGrant.detail', {
        agent,
        channel: card.channelTitle,
        device,
        directory: card.workingDirectory,
        requester,
      })}
    />
  );
};

export const ConnectorRequestCard = ({
  disabled,
  request,
}: {
  disabled?: boolean;
  request: ChannelConnectorRequest;
}) => {
  const { t } = useTranslation('channel');
  const navigate = useWorkspaceAwareNavigate();
  const useFetchConnectors = useToolStore((s) => s.useFetchConnectors);
  useFetchConnectors(true);
  const connectors = useToolStore(connectorSelectors.connectedConnectors);
  const [customOpen, setCustomOpen] = useState(false);
  const connected = connectorRequestConnected(request, connectors);
  const customPrefill = useMemo(
    () => ({ name: request.name, url: request.url ?? undefined }),
    [request.name, request.url],
  );

  const connect = () => {
    if (request.source === 'custom' && request.url) {
      setCustomOpen(true);
      return;
    }
    const params = new URLSearchParams({ q: request.name || request.identifier });
    navigate(`${MARKETPLACE_APPS_PATH}?${params.toString()}`);
  };

  return (
    <>
      <RequestCard
        icon={Plug}
        title={t('connectorRequest.title', { name: request.name })}
        actions={
          connected ? (
            <Tag color={'success'}>{t('connectorRequest.connected')}</Tag>
          ) : (
            <Button disabled={disabled} size={'small'} variant={'primary'} onClick={connect}>
              {request.source === 'custom'
                ? t('connectorRequest.add')
                : t('connectorRequest.connect')}
            </Button>
          )
        }
        description={
          <>
            {t('connectorRequest.detail', { name: request.name })}
            {request.reason && ` ${request.reason}`}
          </>
        }
      />
      {request.source === 'custom' && request.url && (
        <AddConnectorModal
          open={customOpen}
          prefill={customPrefill}
          onClose={() => setCustomOpen(false)}
        />
      )}
    </>
  );
};
