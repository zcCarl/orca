import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'
const id = lazyZodSchema(() => z.string().min(1).max(200))

export const ChannelId = lazyZodSchema(() => z.object({ id }).strict())

export const OptionalChannelId = lazyZodSchema(() => z.object({ id: id.optional() }).strict())

export const ChannelKey = lazyZodSchema(() =>
  z.object({ id: z.string().min(1).max(4096), key: z.string().min(1).max(16384) }).strict()
)

export const ChannelUpdate = lazyZodSchema(() =>
  z
    .object({
      agentChannels: z.array(z.record(z.string(), z.unknown())).max(100).optional(),
      agentChannelRelay: z.record(z.string(), z.unknown()).optional()
    })
    .strict()
)

export const ChannelEndpoints = lazyZodSchema(() =>
  z.object({ urls: z.array(z.string().max(4096)).max(16) }).strict()
)

export const ChannelModels = lazyZodSchema(() =>
  z
    .object({
      protocol: z.enum(['anthropic', 'openai', 'gemini']),
      baseUrl: z.string().max(4096),
      authStyle: z.enum(['x-api-key', 'bearer', 'both']).optional(),
      key: z.string().max(16384).optional(),
      channelId: id.optional()
    })
    .strict()
)

export const AgentShellUpdate = lazyZodSchema(() => z.object({ enabled: z.boolean() }).strict())
