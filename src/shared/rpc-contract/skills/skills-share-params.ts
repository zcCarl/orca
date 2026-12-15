import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const identifier = lazyZodSchema(() => z.string().regex(/^[A-Za-z0-9_-]{1,128}$/))
const workspace = lazyZodSchema(() => z.string().min(1).max(4096))

export const SkillsShareReviewParams = lazyZodSchema(() =>
  z.strictObject({
    namespace: z.string().regex(/^[a-f0-9]{16}$/),
    shareId: identifier,
    destination: z.union([
      z.strictObject({ scope: z.literal('global') }),
      z.strictObject({ scope: z.literal('workspace'), worktreeId: workspace }),
      z.strictObject({ scope: z.literal('workspace'), folderWorkspaceId: workspace })
    ])
  })
)

export const SkillsShareInstallParams = lazyZodSchema(() =>
  z.strictObject({
    reviewId: z.uuid(),
    selectedSkillIds: z
      .array(identifier)
      .min(1)
      .max(512)
      .refine((ids) => new Set(ids).size === ids.length)
  })
)

export type PhoneSkillReviewRequest = z.infer<typeof SkillsShareReviewParams>
export type PhoneSkillInstallRequest = z.infer<typeof SkillsShareInstallParams>
