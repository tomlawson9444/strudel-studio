// Shared types for user custom sounds, remote Strudel sample packs, and web-discovered audio.

export type CustomSoundKind = 'oneshot' | 'loop' | 'melodic' | 'fx';

export interface CustomSoundSource {
  kind: 'upload' | 'web' | 'disk';
  provider?: 'strudel-pack' | 'wikimedia' | 'archive' | 'url';
  title?: string;
  url?: string;
  author?: string;
  license?: string;
}

export interface CustomSound {
  id: string;
  /** Strudel sound name (lowercase identifier, e.g. `my_amen`, `rain_bed`). */
  name: string;
  kind: CustomSoundKind;
  /** Optional loop length in bars for beat/music loops (used with `.loopAt(bars)`). */
  bars?: number;
  bpm?: number;
  key?: string;
  description: string;
  tags: string[];
  /** Stored filenames inside the local `samples/` folder. */
  files: string[];
  /** Whether AI agents may see and weave this sound into tracks. */
  allowAi: boolean;
  source: CustomSoundSource;
  addedAt: number;
}

export interface SamplePack {
  id: string;
  name: string;
  /** Strudel `samples(...)` source, e.g. `github:eddyflux/crate` or `https://.../strudel.json`. */
  source: string;
  description?: string;
  /** Real sound names parsed from the pack's `strudel.json` manifest. */
  soundNames: string[];
  allowAi: boolean;
  addedAt: number;
}

export interface WebSoundCandidate {
  id: string;
  title: string;
  suggestedName: string;
  kind: CustomSoundKind;
  url: string;
  duration?: number;
  size?: number;
  provider: 'strudel-pack' | 'wikimedia' | 'archive';
  packName?: string;
  author?: string;
  license?: string;
  description?: string;
}

export interface FeaturedPack {
  name: string;
  source: string;
  description: string;
}

export const FEATURED_PACKS: FeaturedPack[] = [
  { name: 'Crate (lofi & hip-hop)', source: 'github:eddyflux/crate', description: 'Dusty snares, kicks, hats, bass & Rhodes chops' },
  { name: 'Clean Breaks', source: 'github:yaxu/clean-breaks', description: 'Classic funk & soul drum breaks ready for .loopAt() / .slice()' },
  { name: 'Switchangel Breaks', source: 'github:switchangel/breaks', description: 'Jungle & breakbeat loops for chopping' },
  { name: 'Switchangel Pads', source: 'github:switchangel/pad', description: 'Atmospheric synth pads and textures' },
];
