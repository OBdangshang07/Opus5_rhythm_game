<script setup lang="ts">
import { computed } from 'vue';
import { describeMods, MOD_ORDER, MODS, multiplierOf, rateOf, type ModId } from '@/core/game/Mods';

const props = defineProps<{ modelValue: ModId[]; compact?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [ModId[]] }>();

const multiplier = computed(() => multiplierOf(props.modelValue));
const rate = computed(() => rateOf(props.modelValue));

function toggle(id: ModId) {
  const def = MODS[id];
  const has = props.modelValue.includes(id);
  let next = props.modelValue.filter((m) => m !== id);
  if (!has) {
    if (def.group) next = next.filter((m) => MODS[m].group !== def.group);
    next.push(id);
  }
  emit('update:modelValue', MOD_ORDER.filter((m) => next.includes(m)));
}
</script>

<template>
  <div class="mods" :class="{ compact }">
    <button
      v-for="id in MOD_ORDER"
      :key="id"
      class="mod"
      :class="{ on: modelValue.includes(id) }"
      :title="MODS[id].description"
      type="button"
      @click="toggle(id)"
    >
      <span class="label">{{ MODS[id].label }}</span>
      <span v-if="!compact" class="name">{{ MODS[id].name }}</span>
      <span class="mult mono">×{{ MODS[id].multiplier.toFixed(2) }}</span>
    </button>

    <div class="summary">
      <span class="nb-chip">{{ describeMods(modelValue) }}</span>
      <span class="nb-chip">速率 <b class="mono">{{ rate.toFixed(2) }}×</b></span>
      <span class="nb-chip" :class="{ up: multiplier > 1, down: multiplier < 1 }">
        分数倍率 <b class="mono">×{{ multiplier.toFixed(3) }}</b>
      </span>
    </div>
  </div>
</template>

<style scoped>
.mods {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.mod {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 92px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--stroke);
  background: rgba(10, 14, 32, 0.6);
  cursor: pointer;
  transition: all 0.15s ease;
  text-align: left;
}
.mod:hover {
  border-color: var(--stroke-strong);
  transform: translateY(-1px);
}
.mod.on {
  border-color: var(--cyan);
  background: linear-gradient(150deg, rgba(69, 224, 255, 0.2), rgba(120, 110, 255, 0.14));
  box-shadow: 0 0 0 1px rgba(69, 224, 255, 0.28), 0 6px 20px rgba(69, 224, 255, 0.16);
}
.label {
  font-weight: 800;
  font-size: 14px;
  letter-spacing: 0.04em;
}
.name {
  font-size: 10.5px;
  color: var(--text-3);
}
.mult {
  font-size: 10px;
  color: var(--text-2);
}
.compact .mod {
  min-width: 0;
  padding: 6px 10px;
  flex-direction: row;
  align-items: center;
  gap: 7px;
}
.summary {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  align-items: center;
  width: 100%;
  margin-top: 2px;
}
.summary .up {
  color: var(--green);
  border-color: rgba(107, 255, 176, 0.35);
}
.summary .down {
  color: var(--red);
  border-color: rgba(255, 107, 134, 0.35);
}
</style>
