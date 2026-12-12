export function agentChannelModelGroups<
  T extends { channel?: { id: string | null; name: string } }
>(models: readonly T[]) {
  const groups = new Map<string, { key: string; channel: T['channel']; models: T[] }>()
  for (const model of models) {
    const key = model.channel ? JSON.stringify(model.channel.id) : 'ungrouped'
    let group = groups.get(key)
    if (!group) {
      group = { key, channel: model.channel, models: [] }
      groups.set(key, group)
    }
    group.models.push(model)
  }
  return [...groups.values()]
}
