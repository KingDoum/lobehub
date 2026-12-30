import type { AIImageModelCard } from '../types/aiModel';

// Use the bare Images API id. A trailing `:image` routes through chat completions.
// Gateways expose different catalogs, so keep the account's enablement choice.
export const senseNovaLite: AIImageModelCard = {
  displayName: 'SenseNova U1.6 Lite',
  id: 'sensenova-u1.6-lite',
  parameters: {
    outputFormat: { default: 'png', enum: ['png', 'jpeg', 'webp'] },
    prompt: { default: '' },
    size: {
      default: '2048x2048',
      enum: ['2048x2048', '2720x1536', '1536x2720', '1664x2496', '2496x1664', '4096x4096', 'auto'],
    },
    watermark: { default: true },
  },
  type: 'image',
};

export const allModels = [senseNovaLite];

export default allModels;
