'use client';

import { Switch } from '@lobehub/ui';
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

/** Account preferences for the page-level pet. Privacy options default to off. */
const DesktopPetSettings = memo(() => {
  const { t } = useTranslation('setting');
  const enabled = useUserStore(userGeneralSettingsSelectors.desktopPetEnabled);
  const celebrate = useUserStore(userGeneralSettingsSelectors.desktopPetCelebrate);
  const showAgentNames = useUserStore(userGeneralSettingsSelectors.desktopPetShowAgentNames);
  const showTopicTitles = useUserStore(userGeneralSettingsSelectors.desktopPetShowTopicTitles);
  const updateGeneralConfig = useUserStore((state) => state.updateGeneralConfig);
  const { status, lastSavedAt, save, retry } = useSaveState();
  const form = useForm();

  const update = (value: Partial<UserGeneralConfig>) => save(() => updateGeneralConfig(value));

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
