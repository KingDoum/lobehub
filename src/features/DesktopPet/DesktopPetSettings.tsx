'use client';

import { DESKTOP_PET_SIZES } from '@lobechat/electron-client-ipc/types';
import { Segmented, Switch } from '@lobehub/ui';
import { Form, type FormGroupItem, useForm } from '@lobehub/ui/form';
import { memo } from 'react';
import { useTranslation } from 'react-i18next';

import AutoSaveHint from '@/components/Editor/AutoSaveHint';
import { FORM_STYLE } from '@/const/layoutTokens';
import { SettingsSearchAnchor } from '@/features/SettingsSearch/anchor';
import { useSaveState } from '@/hooks/useSaveState';
import { useUserStore } from '@/store/user';
import { userGeneralSettingsSelectors } from '@/store/user/selectors';
import { type UserGeneralConfig } from '@/types/user/settings';

import { DesktopPetSprite } from './DesktopPetSprite';

/** Account preferences for the page-level pet. Privacy options default to off. */
const DesktopPetSettings = memo(() => {
  const { t } = useTranslation('setting');
  const { t: common } = useTranslation('common');
  const enabled = useUserStore(userGeneralSettingsSelectors.desktopPetEnabled);
  const size = useUserStore(userGeneralSettingsSelectors.desktopPetSize);
  const alerts = useUserStore(userGeneralSettingsSelectors.desktopPetAlerts).split(',');
  const celebrate = useUserStore(userGeneralSettingsSelectors.desktopPetCelebrate);
  const showAgentNames = useUserStore(userGeneralSettingsSelectors.desktopPetShowAgentNames);
  const showTopicTitles = useUserStore(userGeneralSettingsSelectors.desktopPetShowTopicTitles);
  const updateGeneralConfig = useUserStore((state) => state.updateGeneralConfig);
  const { status, lastSavedAt, save, retry } = useSaveState();
  const form = useForm();

  const update = (value: Partial<UserGeneralConfig>) => save(() => updateGeneralConfig(value));

  const labels = [
    t('settingAppearance.desktopPet.size.small'),
    t('settingAppearance.desktopPet.size.medium'),
    t('settingAppearance.desktopPet.size.large'),
    t('settingAppearance.desktopPet.size.extraLarge'),
  ];
  const group: FormGroupItem = {
    children: [
      {
        children: (
          <Switch
            checked={enabled}
            onChange={(checked) => update({ desktopPetEnabled: checked })}
          />
        ),
        desc: (
          <>
            {t('settingAppearance.desktopPet.enabled.desc')}{' '}
            <a
              href={'https://github.com/PC2005-cloud/dsh-pet'}
              rel={'noopener noreferrer'}
              target={'_blank'}
            >
              {t('settingAppearance.desktopPet.credit')}
            </a>
            {' · '}
            <a
              href={'https://creativecommons.org/licenses/by-nc-sa/4.0/'}
              rel={'noopener noreferrer'}
              target={'_blank'}
            >
              {t('settingAppearance.desktopPet.credit.license')}
            </a>
          </>
        ),
        label: (
          <SettingsSearchAnchor id={'appearance-desktop-pet'}>
            {t('settingAppearance.desktopPet.enabled.title')}
          </SettingsSearchAnchor>
        ),
        minWidth: undefined,
      },
      {
        children: (
          <Segmented
            disabled={!enabled}
            value={String(size)}
            options={DESKTOP_PET_SIZES.map((value, index) => ({
              label: labels[index],
              value: String(value),
            }))}
            onChange={(value) => update({ desktopPetSize: Number(value) })}
          />
        ),
        label: t('settingAppearance.desktopPet.size.title'),
        desc: (
          <>
            <span>
              {size} × {size} px
            </span>
            {enabled && (
              <span style={{ display: 'block', width: size, height: size }}>
                <DesktopPetSprite reducedMotion mood="idle" />
              </span>
            )}
          </>
        ),
        minWidth: undefined,
      },
      ...(['running', 'approval', 'failure', 'review', 'budget'] as const).map((key) => ({
        children: (
          <Switch
            checked={alerts.includes(key)}
            disabled={!enabled}
            onChange={(checked) =>
              update({
                desktopPetAlerts: (checked ? [...alerts, key] : alerts.filter((id) => id !== key))
                  .filter(Boolean)
                  .join(','),
              })
            }
          />
        ),
        label: common(`desktopPet.alerts.${key}`),
        minWidth: undefined,
      })),
      {
        children: (
          <Switch
            checked={celebrate}
            disabled={!enabled}
            onChange={(checked) => update({ desktopPetCelebrate: checked })}
          />
        ),
        desc: t('settingAppearance.desktopPet.celebrate.desc'),
        label: t('settingAppearance.desktopPet.celebrate.title'),
        minWidth: undefined,
      },
      {
        children: (
          <Switch
            checked={showAgentNames}
            disabled={!enabled}
            onChange={(checked) => update({ desktopPetShowAgentNames: checked })}
          />
        ),
        desc: t('settingAppearance.desktopPet.showAgentNames.desc'),
        label: t('settingAppearance.desktopPet.showAgentNames.title'),
        minWidth: undefined,
      },
      {
        children: (
          <Switch
            checked={showTopicTitles}
            disabled={!enabled}
            onChange={(checked) => update({ desktopPetShowTopicTitles: checked })}
          />
        ),
        desc: t('settingAppearance.desktopPet.showTopicTitles.desc'),
        label: t('settingAppearance.desktopPet.showTopicTitles.title'),
        minWidth: undefined,
      },
    ],
    extra: <AutoSaveHint lastUpdatedTime={lastSavedAt} saveStatus={status} onRetry={retry} />,
    title: t('settingAppearance.desktopPet.title'),
  };

  return (
    <Form
      collapsible={false}
      form={form}
      items={[group]}
      itemsType={'group'}
      variant={'filled'}
      {...FORM_STYLE}
    />
  );
});

DesktopPetSettings.displayName = 'DesktopPetSettings';

export default DesktopPetSettings;
