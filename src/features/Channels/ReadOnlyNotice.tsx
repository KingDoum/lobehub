import { Flexbox, Icon } from '@lobehub/ui';
import * as stylex from '@stylexjs/stylex';
import { Eye } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import WideScreenContainer from '@/features/WideScreenContainer';

import { styles } from './styles';

/**
 * Stands in for the composer while the reader may follow a conversation but not take part in it:
 * a shared Agent's owner watching a visitor, or a reader looking in on two Agents talking.
 */
export function ReadOnlyNotice({ agentPair = false }: { agentPair?: boolean }) {
  const { t } = useTranslation('channel');

  return (
    <WideScreenContainer fullWidth paddingInline={8}>
      <div role="status" {...stylex.props(styles.archivedNotice)}>
        <Flexbox horizontal align="center" gap={8} style={{ minWidth: 0 }}>
          <Icon icon={Eye} size={16} />
          <span>{t(agentPair ? 'agentPairReadOnlyNotice' : 'shareVisitorReadOnlyNotice')}</span>
        </Flexbox>
      </div>
    </WideScreenContainer>
  );
}
