import { z } from 'zod';

const title = z.string().trim().min(1).max(160);
const key = z.string().regex(/^[\w-]{1,64}$/);
const shared = {
  title,
  short: z.string().max(240).optional(),
  summary: z.string().max(4000).optional(),
};
const decide = z.strictObject({
  ...shared,
  kind: z.literal('decide'),
  actions: z
    .array(z.strictObject({ key, label: title, type: z.enum(['resolve', 'comment']).optional() }))
    .min(1)
    .max(6)
    .refine(
      (rows) => new Set(rows.map((row) => row.key)).size === rows.length,
      'Duplicate action keys',
    )
    .optional(),
  draft: z
    .strictObject({ label: title.optional(), text: z.string().trim().min(1).max(4000) })
    .optional(),
  recommendedAction: key.optional(),
  suggestion: z.string().max(2000).optional(),
  refs: z
    .array(
      z.strictObject({
        title,
        subtitle: z.string().max(400).optional(),
        quote: z.string().max(2000).optional(),
        url: z.string().max(2048).optional(),
        type: z
          .enum(['data', 'document', 'file', 'issue', 'link', 'message', 'pr', 'task'])
          .optional(),
        stats: z
          .array(
            z.strictObject({ label: title, tone: z.enum(['danger', 'ok', 'warn']).optional() }),
          )
          .max(10)
          .optional(),
      }),
    )
    .max(10)
    .optional(),
});
const execute = z.strictObject({
  ...shared,
  kind: z.literal('execute'),
  instruction: z.string().trim().min(1).max(10000),
  recommendedAgentIds: z.array(key).max(10).optional(),
});
export const decisionInput = z.strictObject({
  title: title.optional(),
  items: z
    .array(z.discriminatedUnion('kind', [decide, execute]))
    .min(1)
    .max(10),
});
