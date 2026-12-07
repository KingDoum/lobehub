'use client';

import type { ChannelPublicMember, ChannelRoundtableMode } from '@lobechat/types';
import {
  Button,
  Checkbox,
  Flexbox,
  Input,
  InputNumber,
  Select,
  Text,
  TextArea,
  useModalContext,
} from '@lobehub/ui';
import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import { UsersRound } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { channelActions } from '@/store/channel';

import { MemberAvatar } from '../MemberAvatar';
import { memberName } from '../memberName';
import {
  createRoundtableDraft,
  ensureRoundtableHost,
  type RoundtableDraft,
  roundtableAgents,
  roundtableValidationKey,
} from './form';

const styles = stylex.create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
  },
  agentRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    minHeight: 36,
    paddingBlock: 4,
    paddingInline: 8,
    borderRadius: 8,
    cursor: 'pointer',
    backgroundColor: {
      'default': 'transparent',
      ':hover': cssVar.colorFillTertiary,
    },
  },
  numberRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 120px 1fr 120px',
    alignItems: 'center',
    gap: 8,
  },
});

const modes: ChannelRoundtableMode[] = ['discussion', 'review', 'debate'];

export function StartRoundtableContent({
  channelId,
  initialAgenda,
  members,
  onConsumed,
  onStarted,
}: {
  channelId: string;
  initialAgenda: string;
  members: ChannelPublicMember[];
  onConsumed?: () => void;
  onStarted?: (threadId: string) => void;
}) {
  const { t } = useTranslation('channel');
  const { close } = useModalContext();
  const [draft, setDraft] = useState(() => createRoundtableDraft(members, initialAgenda));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const agents = roundtableAgents(members);
  const selectedAgents = agents.filter((member) => draft.participantMemberIds.includes(member.id));
  const update = (patch: Partial<RoundtableDraft>) =>
    setDraft((current) => ensureRoundtableHost({ ...current, ...patch }));
  const toggleParticipant = (memberId: string, checked: boolean) =>
    update({
      participantMemberIds: checked
        ? [...draft.participantMemberIds, memberId]
        : draft.participantMemberIds.filter((id) => id !== memberId),
    });
  const start = async () => {
    const validation = roundtableValidationKey(draft);
    if (validation) {
      setError(t(validation));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await channelActions.startRoundtable({
        agenda: draft.agenda,
        channelId,
        hostMemberId: draft.hostMemberId,
        maxCostUsd: draft.maxCostUsd,
        maxDurationMinutes: draft.maxDurationMinutes,
        maxRounds: draft.maxRounds,
        mode: draft.mode,
        participantMemberIds: draft.participantMemberIds,
        requestKey: crypto.randomUUID(),
        title: draft.title || draft.agenda,
      });
      onConsumed?.();
      close();
      onStarted?.(result.threadId);
    } catch (cause) {
      console.error('Failed to start Channel roundtable', cause);
      setError(t('roundtable.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Flexbox gap={20} paddingBlock={8}>
      <div {...stylex.props(styles.section)}>
        <Text weight={500}>{t('roundtable.agenda')}</Text>
        <TextArea
          autoSize={{ maxRows: 6, minRows: 3 }}
          placeholder={t('roundtable.agendaPlaceholder')}
          value={draft.agenda}
          onChange={(event) => {
            const agenda = event.target.value;
            update({
              agenda,
              title: draft.title || agenda.trim().split('\n')[0]?.slice(0, 100) || '',
            });
          }}
        />
      </div>

      <div {...stylex.props(styles.section)}>
        <Flexbox horizontal align="center" gap={8}>
          <UsersRound size={16} />
          <Text weight={500}>{t('roundtable.participants')}</Text>
        </Flexbox>
        {agents.map((member) => {
          const checked = draft.participantMemberIds.includes(member.id);
          return (
            <label key={member.id} {...stylex.props(styles.agentRow)}>
              <Checkbox checked={checked} onChange={(next) => toggleParticipant(member.id, next)} />
              <MemberAvatar member={member} size={24} />
              <Text ellipsis>{memberName(member, t('deletedMember'))}</Text>
            </label>
          );
        })}
      </div>

      <div {...stylex.props(styles.section)}>
        <Text weight={500}>{t('roundtable.host')}</Text>
        <Select
          disabled={selectedAgents.length === 0}
          options={selectedAgents.map((member) => ({
            label: memberName(member, t('deletedMember')),
            value: member.id,
          }))}
          value={draft.hostMemberId || undefined}
          onChange={(hostMemberId) => update({ hostMemberId: String(hostMemberId) })}
        />
      </div>

      <Flexbox horizontal gap={12}>
        <div {...stylex.props(styles.section)} style={{ flex: 1 }}>
          <Text weight={500}>{t('roundtable.mode')}</Text>
          <Select
            options={modes.map((mode) => ({
              label: t(`roundtable.mode.${mode}`),
              value: mode,
            }))}
            value={draft.mode}
            onChange={(mode) => update({ mode: mode as ChannelRoundtableMode })}
          />
        </div>
        <div {...stylex.props(styles.section)} style={{ flex: 1 }}>
          <Text weight={500}>{t('roundtable.titleLabel')}</Text>
          <Input
            placeholder={t('roundtable.titlePlaceholder')}
            value={draft.title}
            onChange={(event) => update({ title: event.target.value })}
          />
        </div>
      </Flexbox>

      <div {...stylex.props(styles.numberRow)}>
        <Text weight={500}>{t('roundtable.maxRounds')}</Text>
        <InputNumber
          max={6}
          min={1}
          value={draft.maxRounds}
          onChange={(value) => update({ maxRounds: Number(value) || 3 })}
        />
        <Text weight={500}>{t('roundtable.duration')}</Text>
        <InputNumber
          max={120}
          min={1}
          suffix={t('roundtable.minutesShort')}
          value={draft.maxDurationMinutes}
          onChange={(value) => update({ maxDurationMinutes: Number(value) || 15 })}
        />
      </div>

      <div {...stylex.props(styles.section)}>
        <Text weight={500}>{t('roundtable.budget')}</Text>
        <InputNumber
          min={0}
          prefix="$"
          value={draft.maxCostUsd}
          onChange={(value) => update({ maxCostUsd: value === null ? undefined : Number(value) })}
        />
        <Text fontSize={12} type="secondary">
          {t('roundtable.budgetHint')}
        </Text>
      </div>

      {error && <Text type="danger">{error}</Text>}

      <Flexbox horizontal gap={8} justify="flex-end">
        <Button disabled={busy} onClick={close}>
          {t('cancel')}
        </Button>
        <Button loading={busy} variant="primary" onClick={start}>
          {t('roundtable.start')}
        </Button>
      </Flexbox>
    </Flexbox>
  );
}
