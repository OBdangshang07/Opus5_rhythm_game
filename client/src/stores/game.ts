import { ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';
import type { Chart } from '@/core/types';
import type { ModId } from '@/core/game/Mods';
import type { PlayResult } from '@/core/game/GameEngine';
import { AudioEngine } from '@/core/audio/AudioEngine';

let engineSingleton: AudioEngine | null = null;

/** One AudioContext for the whole app; browsers limit how many you may create. */
export function audioEngine(): AudioEngine {
  if (!engineSingleton) engineSingleton = new AudioEngine();
  return engineSingleton;
}

export interface PendingReplay {
  events: number[];
  meta: { username: string; score: number; accuracy: number; mods: string[]; maxCombo: number };
}

/**
 * Everything the play/result/editor screens hand to each other.
 * `shallowRef` for charts and buffers: they are large and never deeply mutated,
 * so deep reactivity would only cost time.
 */
export const useGameStore = defineStore('game', () => {
  const chart = shallowRef<Chart | null>(null);
  const mods = ref<ModId[]>([]);
  const result = shallowRef<PlayResult | null>(null);
  const replay = shallowRef<PendingReplay | null>(null);
  const autoplay = ref(false);

  /** Set by the editor / uploader so PlayView can use an already-decoded buffer. */
  const localBuffer = shallowRef<AudioBuffer | null>(null);
  const localBufferUrl = ref<string | null>(null);

  /** Multiplayer: when set, PlayView reports live progress to the room. */
  const battleRoom = ref<string | null>(null);
  const battleStartAt = ref<number | null>(null);

  function setChart(next: Chart | null): void {
    chart.value = next;
  }

  function setLocalBuffer(buffer: AudioBuffer | null, url: string | null): void {
    localBuffer.value = buffer;
    localBufferUrl.value = url;
  }

  function clearBattle(): void {
    battleRoom.value = null;
    battleStartAt.value = null;
  }

  return {
    chart,
    mods,
    result,
    replay,
    autoplay,
    localBuffer,
    localBufferUrl,
    battleRoom,
    battleStartAt,
    setChart,
    setLocalBuffer,
    clearBattle,
  };
});
