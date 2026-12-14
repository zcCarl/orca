import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const ToolMetadata = {
  commandRoute: lazyZodSchema(() => z.string().optional()),
  mcpIdentity: lazyZodSchema(() => z.object({ server: z.string(), tool: z.string() }).optional()),
  exitCode: lazyZodSchema(() => z.number().int().optional()),
  durationMs: lazyZodSchema(() => z.number().nonnegative().optional()),
  webSearchResults: lazyZodSchema(() =>
    z.array(z.object({ title: z.string(), url: z.string() })).optional()
  ),
  outputImagePaths: lazyZodSchema(() => z.array(z.string()).optional())
}

/** Provider IDs are opaque; reject all-whitespace values without rewriting valid IDs. */
export const ProviderCallId = lazyZodSchema(() =>
  z
    .string()
    .refine((value) => value.trim().length > 0, 'callId must contain a non-whitespace character')
)
