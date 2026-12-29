import { markdownToTxt } from '@/utils/markdownToTxt';

const markdownImage = /!\[[^\]]*\]\([^)]*\)/gu;
const channelReference = /<#[^>\s]+>/gu;
const graphemeSegmenter =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : undefined;

const graphemes = (value: string): string[] =>
  graphemeSegmenter
    ? [...graphemeSegmenter.segment(value)].map(({ segment }) => segment)
    : [...value];

const truncateGraphemes = (value: string, max: number) => {
  const characters = graphemes(value);
  if (characters.length <= max) return value;
  return `${characters
    .slice(0, max - 1)
    .join('')
    .trimEnd()}…`;
};

/**
 * One plain-text excerpt for thread lists and message cards. Channel references survive in the
 * model as graph links, not as readable copy; showing their channel/thread ids in a preview is
 * noise and can expose unrelated navigation targets.
 */
export const threadReplyPreview = (content: string | null | undefined, fallback = '') => {
  if (!content) return fallback;

  const withoutEmbedded = content
    .replaceAll(markdownImage, ' ')
    .replaceAll(channelReference, ' ')
    .trim();
  const plain = markdownToTxt(withoutEmbedded).replaceAll(/\s+/gu, ' ').trim();

  if (!plain) return fallback;
  return truncateGraphemes(plain, 280);
};
