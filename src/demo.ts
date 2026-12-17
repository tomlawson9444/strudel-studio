// Two hand-written tracks so the app is explorable before any AI call.
import nightDrive from '../examples/night-drive.studio.json';
import tapeGarden from '../examples/tape-garden.studio.json';
import { uid, type Track } from '../shared/track';

export function demoTracks(): Track[] {
  const now = Date.now();
  return [nightDrive, tapeGarden].map((t, i) => ({
    ...(structuredClone(t) as Track),
    id: uid(),
    tags: ['demo'],
    chat: [{ role: 'ai' as const, text: 'A demo track. Press play, then try muting layers or editing their code.', at: now }],
    createdAt: now - i,
    updatedAt: now - i,
  }));
}
