import type { ChartNote, KeyMode } from '../types';

export type ModId = 'HD' | 'MR' | 'DT' | 'NC' | 'HT';

export interface ModDef {
  id: ModId;
  name: string;
  label: string;
  description: string;
  /** score multiplier contributed by this mod */
  multiplier: number;
  /** playback-rate override, if any */
  rate?: number;
  /** mods in the same group are mutually exclusive */
  group?: string;
}

export const MODS: Record<ModId, ModDef> = {
  DT: {
    id: 'DT',
    name: '加速 1.5x',
    label: '1.5×',
    description: '音频与谱面整体加速到 1.5 倍，判定窗口在真实时间上收紧',
    multiplier: 1.12,
    rate: 1.5,
    group: 'rate',
  },
  NC: {
    id: 'NC',
    name: '加速 2.0x',
    label: '2.0×',
    description: '双倍速。判定窗口在真实时间上只剩一半',
    multiplier: 1.24,
    rate: 2.0,
    group: 'rate',
  },
  HT: {
    id: 'HT',
    name: '减速 0.5x',
    label: '0.5×',
    description: '半速播放，练习用。分数倍率大幅降低',
    multiplier: 0.5,
    rate: 0.5,
    group: 'rate',
  },
  HD: {
    id: 'HD',
    name: 'Hidden',
    label: 'HD',
    description: '音符接近判定线时逐渐淡出消失',
    multiplier: 1.06,
  },
  MR: {
    id: 'MR',
    name: 'Mirror',
    label: 'MR',
    description: '谱面左右镜像翻转',
    multiplier: 1.0,
  },
};

export const MOD_ORDER: ModId[] = ['DT', 'NC', 'HT', 'HD', 'MR'];

export function rateOf(mods: readonly ModId[]): number {
  for (const m of mods) {
    const r = MODS[m]?.rate;
    if (r) return r;
  }
  return 1;
}

export function multiplierOf(mods: readonly ModId[]): number {
  return mods.reduce((acc, m) => acc * (MODS[m]?.multiplier ?? 1), 1);
}

/** Canonical leaderboard bucket key. Must match server/src/game/scoring.ts. */
export function modKeyOf(mods: readonly ModId[]): string {
  const ordered = (['HD', 'MR', 'DT', 'NC', 'HT'] as ModId[]).filter((m) => mods.includes(m));
  return ordered.length ? ordered.join('+') : 'NM';
}

export function toggleMod(mods: readonly ModId[], id: ModId): ModId[] {
  const def = MODS[id];
  if (mods.includes(id)) return mods.filter((m) => m !== id);
  let next = [...mods];
  if (def.group) next = next.filter((m) => MODS[m].group !== def.group);
  next.push(id);
  return MOD_ORDER.filter((m) => next.includes(m));
}

export function describeMods(mods: readonly ModId[]): string {
  if (!mods.length) return 'No Mod';
  return mods.map((m) => MODS[m].label).join(' + ');
}

/** Mirror flips every lane index, including slide destinations. */
export function applyMirror(notes: readonly ChartNote[], keyMode: KeyMode): ChartNote[] {
  return notes.map((n) => ({
    ...n,
    lane: keyMode - 1 - n.lane,
    ...(n.toLane !== undefined ? { toLane: keyMode - 1 - n.toLane } : {}),
  }));
}

export function applyMods(notes: readonly ChartNote[], keyMode: KeyMode, mods: readonly ModId[]): ChartNote[] {
  let out = notes as ChartNote[];
  if (mods.includes('MR')) out = applyMirror(out, keyMode);
  return out;
}
