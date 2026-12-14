import * as z from 'zod'

export const ToolMetadata = {
  commandRoute: z.string().optional(),
  mcpIdentity: z.object({ server: z.string(), tool: z.string() }).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional()
}

/** Provider IDs are opaque; reject all-whitespace values without rewriting valid IDs. */
export const ProviderCallId = z
  .string()
  .refine((value) => value.trim().length > 0, 'callId must contain a non-whitespace character')
