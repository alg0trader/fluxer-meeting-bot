import { AudioStream, RoomEvent, TrackKind } from '@livekit/rtc-node';
import { SAMPLE_RATE, Segmenter } from './audio.js';

/**
 * Listens to every audio track in a LiveKit room and reports utterances per speaker.
 *
 * This reads the room directly rather than using @fluxerjs/voice's `audioFrame` event:
 * as of 3.5.0 that abandons a pending read every 100 ms of silence, and each abandoned
 * read later swallows a frame, so people lose speech after being muted.
 */
export function listenToRoom(room, { threshold, onUtterance }) {
  const active = new Map(); // track sid -> {segmenter, reader}

  const add = (track, participant) => {
    if (track?.kind !== TrackKind.KIND_AUDIO || active.has(track.sid)) return;
    const identity = participant.identity;
    const segmenter = new Segmenter((u) => onUtterance({ identity, ...u }), threshold);
    const reader = new AudioStream(track, { sampleRate: SAMPLE_RATE, numChannels: 1 }).getReader();
    const entry = { segmenter, reader };
    active.set(track.sid, entry);
    (async () => {
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // Copy: the SDK may reuse the frame's memory.
          segmenter.push(Int16Array.from(value.data));
        }
      } catch (err) {
        console.error('audio stream failed', identity, err);
      } finally {
        segmenter.flush();
        if (active.get(track.sid) === entry) active.delete(track.sid);
      }
    })();
  };

  const remove = (track) => {
    const entry = active.get(track?.sid);
    if (!entry) return;
    active.delete(track.sid);
    entry.segmenter.flush();
    entry.reader.cancel().catch(() => {});
  };

  const onSubscribed = (track, _publication, participant) => add(track, participant);
  room.on(RoomEvent.TrackSubscribed, onSubscribed);
  room.on(RoomEvent.TrackUnsubscribed, remove);
  for (const participant of room.remoteParticipants.values()) {
    for (const publication of participant.trackPublications.values()) add(publication.track, participant);
  }

  const timer = setInterval(() => {
    for (const { segmenter } of active.values()) segmenter.tick();
  }, 250);

  return function stop() {
    clearInterval(timer);
    room.off(RoomEvent.TrackSubscribed, onSubscribed);
    room.off(RoomEvent.TrackUnsubscribed, remove);
    for (const { segmenter, reader } of active.values()) {
      segmenter.flush();
      reader.cancel().catch(() => {});
    }
    active.clear();
  };
}
