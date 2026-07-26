<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { ApiError } from '@/api/client';
import { useSession } from '@/stores/session';

const session = useSession();
const router = useRouter();

const mode = ref<'login' | 'register'>('login');
const username = ref('');
const password = ref('');
const busy = ref(false);
const error = ref<string | null>(null);

const isRegister = computed(() => mode.value === 'register');

async function submit() {
  error.value = null;
  busy.value = true;
  try {
    if (isRegister.value) await session.register(username.value, password.value);
    else await session.login(username.value, password.value);
    await router.push('/songs');
  } catch (err) {
    error.value =
      err instanceof ApiError
        ? [err.message, ...(err.issues ?? []).map((i) => i.message)].join(' · ')
        : (err as Error).message;
  } finally {
    busy.value = false;
  }
}

const perks = [
  { icon: '◆', text: '成绩自动提交到全球排行榜，按谱面 × Mod 分桶' },
  { icon: '▶', text: '每局回放自动上传，可逐帧回看自己或他人的操作' },
  { icon: '⇄', text: '好友系统与双人实时对战房间' },
  { icon: '⚙', text: '校准与键位随账号跨设备同步' },
  { icon: '↑', text: '上传自己的音乐并发布谱面' },
];
</script>

<template>
  <div class="wrap">
    <div class="split">
      <!-- ------------------------------ pitch ------------------------------ -->
      <section class="pitch nb-rise" style="--i: 0">
        <span class="nb-eyebrow">账号</span>
        <h1 class="nb-display">
          登录后，<br /><span class="nb-grad-text">成绩才会留下痕迹</span>
        </h1>
        <p class="nb-sub">
          本地游玩、谱面编辑与自动生成都<strong>无需登录</strong>。<br />
          账号解锁的是与其他玩家有关的一切：
        </p>
        <ul class="perks">
          <li v-for="(p, i) in perks" :key="p.text" class="nb-rise" :style="{ '--i': i + 1 }">
            <span class="pi">{{ p.icon }}</span>{{ p.text }}
          </li>
        </ul>
        <RouterLink to="/songs" class="skip">先随便玩玩 →</RouterLink>
      </section>

      <!-- ------------------------------ form ------------------------------- -->
      <form class="card nb-panel nb-sheen nb-rise" style="--i: 1" @submit.prevent="submit">
        <div class="tabs">
          <button type="button" class="tab" :class="{ on: !isRegister }" @click="mode = 'login'">登录</button>
          <button type="button" class="tab" :class="{ on: isRegister }" @click="mode = 'register'">注册</button>
        </div>

        <label class="field">
          <span class="nb-label">用户名</span>
          <input
            v-model="username"
            class="nb-input"
            autocomplete="username"
            placeholder="3–20 位字母 / 数字 / _ - ."
            required
          />
        </label>

        <label class="field">
          <span class="nb-label">密码</span>
          <input
            v-model="password"
            class="nb-input"
            type="password"
            :autocomplete="isRegister ? 'new-password' : 'current-password'"
            placeholder="至少 6 位"
            required
          />
        </label>

        <p v-if="error" class="err">{{ error }}</p>

        <button class="nb-btn primary lg submit" type="submit" :disabled="busy">
          <span v-if="busy" class="nb-spinner" />
          {{ isRegister ? '创建账号' : '登录' }}
        </button>

        <p class="fine">
          密码以 bcrypt 哈希存储，会话使用 30 天有效期的 JWT。<br />
          注册时会把你当前的校准与键位设置一并带上。
        </p>
      </form>
    </div>
  </div>
</template>

<style scoped>
.wrap {
  display: grid;
  place-items: center;
  min-height: 100%;
  padding: 50px 24px 70px;
}
.split {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 420px);
  gap: 54px;
  align-items: center;
  max-width: 1000px;
  width: 100%;
}

.pitch h1 {
  font-size: clamp(28px, 4vw, 42px);
  margin: 8px 0 16px;
}
.pitch .nb-sub {
  margin: 0 0 22px;
}
.pitch strong {
  color: var(--text-1);
}
.perks {
  list-style: none;
  margin: 0 0 22px;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 11px;
}
.perks li {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: var(--text-2);
}
.pi {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: var(--r-xs);
  background: var(--accent-grad-soft);
  border: 1px solid var(--stroke);
  color: var(--cyan);
  font-size: 12px;
  flex: none;
}
.skip {
  font-size: 13px;
  font-weight: 650;
}

.card {
  padding: 28px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  padding: 4px;
  border-radius: var(--r-sm);
  background: rgba(0, 0, 0, 0.3);
  border: 1px solid var(--stroke);
}
.tab {
  padding: 9px;
  border: 0;
  border-radius: var(--r-xs);
  background: transparent;
  color: var(--text-3);
  font-weight: 700;
  font-size: 13.5px;
  cursor: pointer;
  transition: all var(--t-fast) var(--ease);
}
.tab:hover {
  color: var(--text-1);
}
.tab.on {
  background: var(--accent-grad);
  color: #05121b;
}

.field {
  display: block;
}
.submit {
  width: 100%;
  margin-top: 4px;
}
.err {
  margin: 0;
  padding: 10px 12px;
  border-radius: var(--r-sm);
  background: rgba(255, 107, 134, 0.1);
  border: 1px solid rgba(255, 107, 134, 0.3);
  color: var(--red);
  font-size: 12.5px;
  line-height: 1.65;
}
.fine {
  margin: 0;
  color: var(--text-4);
  font-size: 11px;
  line-height: 1.8;
  text-align: center;
}

@media (max-width: 900px) {
  .split {
    grid-template-columns: 1fr;
    gap: 30px;
  }
}
</style>
