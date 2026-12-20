// Provider `ha` for the music role (Phase 3, `providers.music: ha`): a Home Assistant media_player alone, for houses
// without Music Assistant. It does what a media_player can do and no more:
//
//   now playing   title (media_title), artist (media_artist), album (media_album_name), cover (entity_picture, through
//                 our image server like the Apple TV's), progress (media_position / media_duration /
//                 media_position_updated_at), playing / paused, volume (volume_level) and mute (is_volume_muted)
//   commands      play / pause / play_pause, next / previous track, volume set (VOL+ / VOL- step), mute,
//                 select_source
//   not here      the library, the queue, grouping speakers, moving the music between rooms, Spotify's recovery: the
//                 Library, Queue and Speakers screens and their Home row are Music Assistant's and are left out
//
// Reads: haPlayer() turns the entity's state into the shape the screens already read from Music Assistant (a player
// with current_media), so Now playing, Home's hero and the volume popup need no second code path. Writes go through
// the sink like every other provider.
import { ha } from '../ha.js';
import { img } from '../images.js';

const PLAYING = { playing: 'playing', paused: 'paused', buffering: 'playing' };

/** The media_player as a Music Assistant-like player, or null while Home Assistant is away or does not know it. */
export function haPlayer(entity, name) {
  const s = entity && ha.connected ? ha.states.get(entity) : null;
  if (!s || s.state === 'unavailable') return null;
  const a = s.attributes ?? {};
  const at = Date.parse(a.media_position_updated_at ?? '') / 1000 || Date.now() / 1000;
  const title = a.media_title ?? null;
  return {
    player_id: entity, display_name: name ?? a.friendly_name ?? entity, available: true, provider: 'ha',
    playback_state: PLAYING[s.state] ?? 'idle', state: PLAYING[s.state] ?? 'idle',
    volume_level: Math.round((a.volume_level ?? 0) * 100), volume_muted: !!a.is_volume_muted,
    active_source: null, group_members: [],
    elapsed_time: a.media_position ?? 0, elapsed_time_last_updated: at,
    current_media: title ? {
      queue_item_id: `${entity}|${a.media_content_id ?? title}`,
      title, artist: a.media_artist ?? a.media_album_artist ?? '', album: a.media_album_name ?? '',
      image_url: a.entity_picture ? img.ent(entity, 512, 512, a.entity_picture) : undefined,
      duration: a.media_duration ?? 0, elapsed_time: a.media_position ?? 0, elapsed_time_last_updated: at
    } : null
  };
}

const unsupported = (what) => () => Promise.reject(new Error(`${what}: not with providers.music ha (Music Assistant only)`));

/** The music role on Home Assistant: the same calls as music_assistant.js, those a media_player has. */
export function haMusic(sink, { player }) {
  const call = (service, data, entity) => sink.ha('media_player', service, data, { entity_id: entity });
  /** players/cmd/<cmd> as Music Assistant names them, on a media_player (default: the room's). */
  const cmd = (c, args = {}, p = player) => {
    switch (c) {
      case 'play_pause': return call('media_play_pause', {}, p);
      case 'play': return call('media_play', {}, p);
      case 'pause': return call('media_pause', {}, p);
      case 'next': return call('media_next_track', {}, p);
      case 'previous': return call('media_previous_track', {}, p);
      case 'volume_set': return call('volume_set', { volume_level: Math.max(0, Math.min(100, Math.round(args.volume_level ?? 0))) / 100 }, p);
      case 'volume_mute': return call('volume_mute', { is_volume_muted: !!args.muted }, p);
      case 'select_source': return call('select_source', { source: args.source }, p);
    }
    return Promise.reject(new Error(`music ${c}: not with providers.music ha`));
  };
  return {
    player, cmd,
    playMedia: unsupported('play from the library'), playIndex: unsupported('the queue'), clearQueue: unsupported('the queue'),
    setShuffle: unsupported('shuffle'), setRepeat: unsupported('repeat'), transferQueue: unsupported('moving the music'),
    join: unsupported('grouping speakers'), leave: unsupported('grouping speakers'),
    recoverSpotify: () => Promise.resolve(false)
  };
}
