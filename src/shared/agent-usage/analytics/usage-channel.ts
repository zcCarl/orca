export type UsageChannel = {
  key: string
  name?: string
  fromSelection?: boolean
}

export type UsageChannelSpend = UsageChannel & {
  tokens: number
  costUsd: number | null
  partlyUnpriced: boolean
}
