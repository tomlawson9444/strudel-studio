import { useEffect, useState } from 'react';
import { getNowPlaying, onNowPlaying } from '../strudel/engine';

/** The id and label of what is playing, or null. */
export function useNowPlaying() {
  const [p, setP] = useState(getNowPlaying());
  useEffect(() => onNowPlaying(setP), []);
  return p;
}
