import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const issue = lazyZodSchema(() =>
  z.strictObject({
    status: z.enum(['unavailable', 'sign-in', 'denied', 'stopped', 'changed', 'expired', 'failed'])
  })
)

export const PhoneSkillReviewResult = lazyZodSchema(() =>
  z.union([
    issue,
    z.strictObject({
      status: z.literal('ready'),
      reviewId: z.uuid(),
      versionId: z.string(),
      name: z.string(),
      description: z.string(),
      compressedBytes: z.number().int().positive(),
      archiveSha256: z.string().regex(/^[a-f0-9]{64}$/),
      skills: z
        .array(
          z.strictObject({
            id: z.string(),
            name: z.string(),
            description: z.string(),
            currentState: z.enum([
              'missing',
              'unchanged',
              'clean-update',
              'modified',
              'unowned',
              'external-link',
              'name-collision'
            ]),
            files: z
              .array(
                z.strictObject({
                  path: z.string(),
                  size: z.number(),
                  executable: z.boolean(),
                  classification: z.enum(['text', 'binary'])
                })
              )
              .min(1)
              .max(512)
          })
        )
        .min(1)
        .max(512)
    })
  ])
)

export const PhoneSkillInstallResult = lazyZodSchema(() =>
  z.union([
    issue,
    z.strictObject({
      status: z.literal('result'),
      skills: z
        .array(
          z.strictObject({
            name: z.string(),
            status: z.enum([
              'installed',
              'updated',
              'unchanged',
              'conflict',
              'partial',
              'cancelled',
              'failed',
              'kept-local'
            ])
          })
        )
        .min(1)
        .max(512)
    })
  ])
)
export type PhoneSkillReview = Extract<z.infer<typeof PhoneSkillReviewResult>, { status: 'ready' }>
export type PhoneSkillOutcome = z.infer<typeof PhoneSkillInstallResult>
