<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from "vue";
import { ChevronLeft, Info, Lock, Palette } from "lucide-vue-next";
import type { LockSettings } from "../types";
import { DESIGN_THEMES, type AppearanceMode, type DesignThemeId } from "../theme";
import { buildAge, localBuildTime } from "../about-build";

const props = defineProps<{
  designTheme: DesignThemeId;
  appearanceMode: AppearanceMode;
  lock: LockSettings;
  lockSupported: boolean;
  platform: "ios" | "android" | "web";
  appVersion: string;
  buildTime: string;
  buildCommit: string;
  devUpdateEnabled: boolean;
  installedCommit: string;
}>();

const emit = defineEmits<{
  back: [];
  "update:designTheme": [id: DesignThemeId];
  "update:appearanceMode": [mode: AppearanceMode];
  "update:lockEnabled": [enabled: boolean];
  "update:lockScope": [scope: "reopen" | "server"];
  checkDevUpdates: [];
}>();

const swatches: Record<DesignThemeId, string> = {
  classic: "#4db6d5",
  clear: "#7398c9",
  "gen z": "#ba82e8",
  jelly: "#66b7c9",
  gruvbox: "#d79921",
  catppuccin: "#cba6f7",
  solarized: "#268bd2",
  hypercolor: "#f05b9a",
};

const appearanceOptions: { id: AppearanceMode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "light", label: "Light" },
  { id: "dark", label: "Dark" },
];

const aboutExpanded = ref(false);
const buildAgeLabel = computed(() => buildAge(props.buildTime));
const exactBuildTime = computed(() => localBuildTime(props.buildTime));
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") aboutExpanded.value = false;
}
watch(
  aboutExpanded,
  (expanded) => {
    if (expanded) window.addEventListener("keydown", onKeydown);
    else window.removeEventListener("keydown", onKeydown);
  },
  { flush: "sync" },
);
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div class="settings-view" data-testid="hub-settings">
    <header class="subhead" :class="{ 'is-ios': platform === 'ios' }">
      <button type="button" class="back-btn" data-testid="hub-settings-back" @click="emit('back')">
        <ChevronLeft :size="22" />
        <span>Servers</span>
      </button>
      <h1 class="subhead-title">Settings</h1>
    </header>

    <div class="settings-scroll">
      <section
        v-if="devUpdateEnabled"
        class="settings-group"
        :class="{ 'is-ios': platform === 'ios' }"
      >
        <div class="group-label">
          <Info :size="16" />
          Dev updates
        </div>
        <div class="kv">
          <span class="kv-label">Installed commit</span>
          <span class="kv-value">{{ installedCommit }}</span>
        </div>
        <button type="button" class="settings-action" @click="emit('checkDevUpdates')">
          Check now
        </button>
      </section>
      <section class="settings-group" :class="{ 'is-ios': platform === 'ios' }">
        <div class="group-label">
          <Palette :size="16" />
          Appearance
        </div>

        <fieldset class="theme-picker" data-testid="hub-theme-picker">
          <legend>Color theme</legend>
          <button
            v-for="t in DESIGN_THEMES"
            :key="t.id"
            type="button"
            class="theme-swatch"
            :class="{ active: designTheme === t.id }"
            :aria-pressed="designTheme === t.id"
            @click="emit('update:designTheme', t.id)"
          >
            <span
              class="theme-swatch-color"
              :style="{ '--swatch': swatches[t.id] }"
              aria-hidden="true"
            />
            <span>{{ t.label }}</span>
          </button>
        </fieldset>

        <div
          class="segmented"
          role="group"
          aria-label="Appearance"
          data-testid="hub-appearance-mode"
        >
          <button
            v-for="opt in appearanceOptions"
            :key="opt.id"
            type="button"
            class="segment"
            :class="{ active: appearanceMode === opt.id }"
            @click="emit('update:appearanceMode', opt.id)"
          >
            {{ opt.label }}
          </button>
        </div>
      </section>

      <section class="settings-group" :class="{ 'is-ios': platform === 'ios' }">
        <div class="group-label">
          <Lock :size="16" />
          Device lock
        </div>
        <p class="hint">
          Require biometrics or your device passcode before reopening the app or opening a saved
          server. Separate from each server's sign-in.
        </p>
        <label class="switch-row">
          <span>Enable device lock</span>
          <button
            type="button"
            class="switch"
            :class="{ on: lock.enabled }"
            role="switch"
            :aria-checked="lock.enabled"
            data-testid="hub-lock-toggle"
            @click="emit('update:lockEnabled', !lock.enabled)"
          >
            <span class="knob" />
          </button>
        </label>
        <template v-if="lock.enabled">
          <label class="field-row">
            <span>Lock on</span>
            <select
              class="styled-select"
              data-testid="hub-lock-scope"
              :value="lock.scope"
              @change="
                emit(
                  'update:lockScope',
                  ($event.target as HTMLSelectElement).value as 'reopen' | 'server',
                )
              "
            >
              <option value="reopen">Reopening the app</option>
              <option value="server">Opening a server</option>
            </select>
          </label>
          <p v-if="!lockSupported" class="warn">
            Biometrics aren't available on this device — the lock will be skipped.
          </p>
        </template>
      </section>

      <section class="settings-group" :class="{ 'is-ios': platform === 'ios' }">
        <div class="group-label">
          <Info :size="16" />
          About
        </div>
        <div class="kv">
          <span class="kv-label">Version</span>
          <span class="kv-value" data-testid="hub-about-version">{{ appVersion }}</span>
        </div>
        <button
          type="button"
          class="about-build-row"
          data-testid="hub-about-build"
          :aria-expanded="aboutExpanded"
          aria-controls="hub-about-build-details"
          @click="aboutExpanded = !aboutExpanded"
        >
          <span class="kv-label">Build</span>
          <span class="kv-value">{{ buildAgeLabel }}</span>
        </button>
        <div v-if="aboutExpanded" id="hub-about-build-details" class="about-build-details">
          <div class="about-build-detail">
            <span class="kv-label">Commit</span>
            <span class="kv-value" data-testid="hub-about-commit">{{ buildCommit }}</span>
          </div>
          <div class="about-build-detail">
            <span class="kv-label">Built</span>
            <span class="kv-value" data-testid="hub-about-build-time">{{ exactBuildTime }}</span>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
