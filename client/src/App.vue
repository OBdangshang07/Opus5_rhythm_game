<script setup lang="ts">
import { computed, onMounted, watch } from 'vue';
import { useRoute, useRouter, type RouteLocationRaw } from 'vue-router';
import AmbientBackdrop from '@/components/AmbientBackdrop.vue';
import { useSession } from '@/stores/session';
import { useRealtime } from '@/stores/realtime';
import { audioEngine } from '@/stores/game';

const session = useSession();
const realtime = useRealtime();
const route = useRoute();
const router = useRouter();

/** Play and tutorial go full-bleed: no chrome, no scrolling, no backdrop cost. */
const immersive = computed(() => route.name === 'play' || route.name === 'tutorial');

const nav: { to: RouteLocationRaw; label: string; key: string }[] = [
  { to: '/songs', label: '选曲', key: 'songs' },
  { to: '/tutorial', label: '新手教程', key: 'tutorial' },
  { to: '/editor', label: '编辑器', key: 'editor' },
  { to: '/leaderboard', label: '排行榜', key: 'leaderboard' },
  { to: '/social', label: '好友对战', key: 'social' },
  { to: '/calibrate', label: '校准', key: 'calibrate' },
  { to: '/settings', label: '设置', key: 'settings' },
];

onMounted(async () => {
  await session.restore();
  if (session.isLoggedIn) realtime.connect();
  audioEngine().setVolumes(session.config.volume);
});

watch(() => session.config.volume, (v) => audioEngine().setVolumes(v), { deep: true });

watch(
  () => session.isLoggedIn,
  (loggedIn) => (loggedIn ? realtime.connect() : realtime.disconnect()),
);

function acceptInvite(code: string) {
  realtime.joinRoom(code);
  realtime.invites = realtime.invites.filter((i) => i.code !== code);
  void router.push('/social');
}
</script>

<template>
  <div class="shell" :class="{ immersive }">
    <AmbientBackdrop v-if="!immersive" />

    <header v-if="!immersive" class="topbar">
      <RouterLink to="/" class="brand">
        <span class="mark">
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <defs>
              <linearGradient id="bg1" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#45e0ff" />
                <stop offset="55%" stop-color="#9d7bff" />
                <stop offset="100%" stop-color="#ff5ad2" />
              </linearGradient>
            </defs>
            <path d="M6 25V7l10 8 10-8v18" fill="none" stroke="url(#bg1)" stroke-width="3.2"
              stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="16" cy="25" r="2.4" fill="url(#bg1)" />
          </svg>
        </span>
        <span class="wordmark">
          <b>NEON</b><i>BEAT</i>
          <small>Rhythm Engine</small>
        </span>
      </RouterLink>

      <nav class="nav">
        <RouterLink
          v-for="item in nav"
          :key="item.key"
          :to="item.to"
          class="nav-link"
          :class="{ active: String(route.name ?? '').startsWith(item.key) }"
        >
          {{ item.label }}
        </RouterLink>
      </nav>

      <div class="account">
        <span
          v-if="session.isLoggedIn"
          class="nb-chip"
          :title="realtime.connected ? `在线 · 往返 ${realtime.roundTrip}ms` : '实时连接已断开'"
        >
          <i class="nb-dot" :class="{ on: realtime.connected }" />
          {{ realtime.connected ? '在线' : '离线' }}
        </span>
        <template v-if="session.isLoggedIn">
          <div class="who">
            <span class="avatar">{{ session.user?.username.slice(0, 1).toUpperCase() }}</span>
            <span class="name">{{ session.user?.username }}</span>
          </div>
          <button class="nb-btn sm ghost" @click="session.logout()">登出</button>
        </template>
        <RouterLink v-else to="/auth" class="nb-btn sm primary">登录 / 注册</RouterLink>
      </div>
    </header>

    <main class="content" :class="{ immersive }">
      <RouterView v-slot="{ Component }">
        <!-- Explicit :duration drives the swap off a timer instead of transitionend,
             which never fires in a backgrounded tab. -->
        <Transition name="nb-fade" mode="out-in" :duration="220">
          <component :is="Component" />
        </Transition>
      </RouterView>
    </main>

    <div v-if="realtime.invites.length" class="invites">
      <div v-for="inv in realtime.invites" :key="inv.code + inv.at" class="invite nb-panel nb-rise">
        <div class="invite-body">
          <span class="nb-eyebrow">对战邀请</span>
          <p><b>{{ inv.from }}</b> 邀请你对战</p>
          <span class="invite-sub">{{ inv.chartTitle ?? '尚未选曲' }} · 房间 {{ inv.code }}</span>
        </div>
        <div class="invite-actions">
          <button class="nb-btn sm primary" @click="acceptInvite(inv.code)">加入</button>
          <button
            class="nb-btn sm ghost"
            @click="realtime.invites = realtime.invites.filter((i) => i.code !== inv.code)"
          >
            忽略
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  min-height: 100%;
  display: flex;
  flex-direction: column;
  isolation: isolate;
}
.shell.immersive {
  height: 100%;
  overflow: hidden;
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  gap: 26px;
  padding: 13px 26px;
  background: linear-gradient(180deg, rgba(4, 6, 15, 0.9), rgba(4, 6, 15, 0.62));
  backdrop-filter: blur(22px) saturate(1.4);
  -webkit-backdrop-filter: blur(22px) saturate(1.4);
  border-bottom: 1px solid var(--stroke);
}
.topbar::after {
  content: '';
  position: absolute;
  inset: auto 0 -1px 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(69, 224, 255, 0.35), rgba(255, 90, 210, 0.28), transparent);
}

.brand {
  display: flex;
  align-items: center;
  gap: 11px;
  color: var(--text-1);
}
.brand:hover {
  color: var(--text-1);
}
.mark {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: var(--r-sm);
  background: rgba(69, 224, 255, 0.08);
  border: 1px solid rgba(69, 224, 255, 0.22);
  box-shadow: inset 0 0 18px rgba(69, 224, 255, 0.16);
}
.mark svg {
  width: 22px;
  height: 22px;
  filter: drop-shadow(0 0 6px rgba(69, 224, 255, 0.6));
}
.wordmark {
  display: flex;
  flex-direction: column;
  line-height: 1.05;
  font-size: 15px;
  letter-spacing: 0.16em;
}
.wordmark b {
  font-weight: 800;
  color: var(--text-1);
}
.wordmark i {
  font-style: normal;
  font-weight: 300;
  color: var(--cyan);
}
.wordmark small {
  font-size: 8.5px;
  letter-spacing: 0.34em;
  color: var(--text-4);
  margin-top: 3px;
}

.nav {
  display: flex;
  gap: 2px;
  flex: 1;
  flex-wrap: wrap;
}
.nav-link {
  position: relative;
  padding: 8px 14px;
  border-radius: var(--r-sm);
  color: var(--text-2);
  font-size: 13.5px;
  font-weight: 600;
  transition: color var(--t-fast) var(--ease), background var(--t-fast) var(--ease);
}
.nav-link:hover {
  background: rgba(140, 175, 255, 0.08);
  color: var(--text-1);
}
.nav-link.active {
  color: var(--text-1);
  background: rgba(69, 224, 255, 0.1);
}
.nav-link.active::after {
  content: '';
  position: absolute;
  left: 14px;
  right: 14px;
  bottom: 2px;
  height: 2px;
  border-radius: 2px;
  background: var(--accent-grad);
  box-shadow: 0 0 10px rgba(69, 224, 255, 0.7);
}

.account {
  display: flex;
  align-items: center;
  gap: 10px;
}
.who {
  display: flex;
  align-items: center;
  gap: 8px;
}
.avatar {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--accent-grad);
  color: #04121b;
  font-weight: 800;
  font-size: 12.5px;
}
.name {
  font-weight: 650;
  font-size: 13.5px;
}

.content {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
}
.content.immersive {
  overflow: hidden;
}

.invites {
  position: fixed;
  right: 20px;
  bottom: 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  z-index: 100;
  max-width: 340px;
}
.invite {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.invite-body p {
  margin: 5px 0 0;
  font-size: 13.5px;
}
.invite-sub {
  display: block;
  color: var(--text-3);
  font-size: 11.5px;
  margin-top: 4px;
}
.invite-actions {
  display: flex;
  gap: 8px;
}

@media (max-width: 900px) {
  .topbar {
    flex-wrap: wrap;
    gap: 12px;
    padding: 12px 16px;
  }
  .nav {
    order: 3;
    width: 100%;
  }
  .wordmark small {
    display: none;
  }
}
</style>
