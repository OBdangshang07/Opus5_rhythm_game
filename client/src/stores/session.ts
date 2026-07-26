import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { api, ApiError, getToken, setToken, type ApiUser } from '@/api/client';
import { DEFAULT_CONFIG, type PlayerConfig } from '@/core/types';

const LOCAL_CONFIG_KEY = 'neonbeat.config';

function loadLocalConfig(): PlayerConfig {
  try {
    const raw = localStorage.getItem(LOCAL_CONFIG_KEY);
    if (!raw) return structuredClone(DEFAULT_CONFIG);
    const parsed = JSON.parse(raw) as Partial<PlayerConfig>;
    return {
      ...structuredClone(DEFAULT_CONFIG),
      ...parsed,
      volume: { ...DEFAULT_CONFIG.volume, ...(parsed.volume ?? {}) },
      gfx: { ...DEFAULT_CONFIG.gfx, ...(parsed.gfx ?? {}) },
      keybinds: { ...DEFAULT_CONFIG.keybinds, ...(parsed.keybinds ?? {}) },
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

/**
 * Session + player configuration.
 *
 * Config is always kept in localStorage so an anonymous player still gets their
 * calibration back; when signed in it is additionally mirrored to the server
 * (debounced) so it follows the account across machines.
 */
export const useSession = defineStore('session', () => {
  const user = ref<ApiUser | null>(null);
  const config = ref<PlayerConfig>(loadLocalConfig());
  const ready = ref(false);
  const error = ref<string | null>(null);

  const isLoggedIn = computed(() => user.value !== null);

  let saveTimer: number | null = null;

  function persistLocal(): void {
    localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(config.value));
  }

  function scheduleServerSave(): void {
    if (!user.value) return;
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      api.saveConfig(config.value).catch(() => undefined);
    }, 700);
  }

  function patchConfig(patch: Partial<PlayerConfig>): void {
    config.value = {
      ...config.value,
      ...patch,
      volume: { ...config.value.volume, ...(patch.volume ?? {}) },
      gfx: { ...config.value.gfx, ...(patch.gfx ?? {}) },
      keybinds: { ...config.value.keybinds, ...(patch.keybinds ?? {}) },
    };
    persistLocal();
    scheduleServerSave();
  }

  async function restore(): Promise<void> {
    if (getToken()) {
      try {
        const { user: u } = await api.me();
        user.value = u;
        // Server config wins on a fresh session — it is the cross-device source of truth.
        config.value = { ...config.value, ...u.config };
        persistLocal();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) setToken(null);
      }
    }
    ready.value = true;
  }

  async function login(username: string, password: string): Promise<void> {
    error.value = null;
    const { token, user: u } = await api.login(username, password);
    setToken(token);
    user.value = u;
    config.value = { ...config.value, ...u.config };
    persistLocal();
  }

  async function register(username: string, password: string): Promise<void> {
    error.value = null;
    const { token, user: u } = await api.register(username, password);
    setToken(token);
    user.value = u;
    // A brand-new account inherits whatever calibration the guest already did.
    await api.saveConfig(config.value).catch(() => undefined);
  }

  function logout(): void {
    setToken(null);
    user.value = null;
  }

  return { user, config, ready, error, isLoggedIn, restore, login, register, logout, patchConfig };
});
