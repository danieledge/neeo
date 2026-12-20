// Provider `music_assistant`: the music role (transport, volume, queue, grouping) on Music Assistant. The reads that
// fill the screens (players, queue, library) stay in ma.js / controller.js; every command goes through the sink.
export function musicAssistant(sink, { player }) {
  const call = sink.ma;
  /** players/cmd/<cmd> on a player (default: the room's). */
  const cmd = (c, args = {}, p = player) => call(`players/cmd/${c}`, { player_id: p, ...args });
  return {
    player,
    cmd,
    /** option: play | replace | next | add | replace_next */
    playMedia: (queueId, media, option = 'play', startItem) => call('player_queues/play_media', { queue_id: queueId, media, option, ...(startItem ? { start_item: startItem } : {}) }, 30_000),
    playIndex: (queueId, index) => call('player_queues/play_index', { queue_id: queueId, index }),
    clearQueue: (queueId) => call('player_queues/clear', { queue_id: queueId }),
    setShuffle: (queueId, on) => call('player_queues/shuffle', { queue_id: queueId, shuffle_enabled: on }),
    setRepeat: (queueId, mode) => call('player_queues/repeat', { queue_id: queueId, repeat_mode: mode }),
    transferQueue: (from, to) => call('player_queues/transfer', { source_queue_id: from, target_queue_id: to, auto_play: true }),
    join: (target, ids) => call('players/cmd/set_members', { target_player: target, player_ids_to_add: ids }),
    leave: (target, ids) => call('players/cmd/set_members', { target_player: target, player_ids_to_remove: ids }),
    /**
     * Spotify allows one stream at a time; a failed start can leave the slot held with nothing playing.
     * If no queue is playing, reload the Spotify provider (same fix as ha-dash /api/ma/recover).
     */
    async recoverSpotify() {
      const queues = await call('player_queues/all');
      if ((queues ?? []).some((q) => q.state === 'playing')) return false;
      const providers = await call('config/providers');
      const spotify = (providers ?? []).filter((p) => p.domain === 'spotify' && p.enabled);
      for (const p of spotify) await call('config/providers/reload', { instance_id: p.instance_id }, 45_000);
      return spotify.length > 0;
    }
  };
}
