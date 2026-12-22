<script setup lang="ts">
import { ref } from "vue";
import { ClipboardPaste, ChevronLeft, Radar } from "lucide-vue-next";

const pasteError = ref("");

defineProps<{
  mode: "add" | "edit";
  name: string;
  url: string;
  busy: boolean;
  validating: boolean;
  error: string;
  saveAnywayAvailable?: boolean;
  canDiscover?: boolean;
  platform: "ios" | "android" | "web";
}>();

const emit = defineEmits<{
  back: [];
  submit: [saveAnyway?: boolean];
  delete: [];
  discover: [];
  "update:name": [v: string];
  "update:url": [v: string];
}>();

async function pasteUrl() {
  pasteError.value = "";
  if (typeof navigator === "undefined" || typeof navigator.clipboard?.readText !== "function") {
    pasteError.value = "Clipboard access is unavailable. Enter the server URL manually.";
    return;
  }
  try {
    const value = await navigator.clipboard.readText();
    if (value?.trim()) emit("update:url", value.trim());
    else pasteError.value = "Clipboard is empty. Copy a server URL and try again.";
  } catch {
    pasteError.value = "Clipboard access is unavailable. Enter the server URL manually.";
  }
}

function updateUrl(value: string) {
  pasteError.value = "";
  emit("update:url", value);
}
</script>

<template>
  <div class="form-view" data-testid="hub-add-server-form">
    <header class="subhead" :class="{ 'is-ios': platform === 'ios' }">
      <button
        type="button"
        class="back-btn"
        data-testid="hub-add-server-back"
        @click="emit('back')"
      >
        <ChevronLeft :size="22" />
        <span>Servers</span>
      </button>
      <h1 class="subhead-title">{{ mode === "add" ? "Add server" : "Edit server" }}</h1>
    </header>

    <div class="form-scroll">
      <button
        v-if="mode === 'add'"
        type="button"
        class="discovery-entry"
        data-testid="hub-find-tailnet"
        :disabled="!canDiscover"
        @click="emit('discover')"
      >
        <span class="discovery-entry-icon"><Radar :size="22" /></span>
        <span class="discovery-entry-copy"
          ><strong>Find servers on my tailnet</strong
          ><small>{{
            canDiscover
              ? "Search from a server you trust"
              : "Save a server first to search its tailnet"
          }}</small></span
        >
        <ChevronLeft v-if="canDiscover" class="discovery-entry-chevron" :size="18" />
      </button>
      <div v-if="mode === 'add'" class="manual-divider"><span>or enter manually</span></div>
      <label class="field">
        <span class="field-label">Display name (optional)</span>
        <input
          data-testid="hub-server-name"
          :value="name"
          type="text"
          placeholder="Example: Home server"
          autocomplete="off"
          enterkeyhint="done"
          @input="emit('update:name', ($event.target as HTMLInputElement).value)"
        />
      </label>
      <label class="field">
        <span class="field-label">Server URL (HTTPS)</span>
        <span class="url-input-wrap">
          <input
            data-testid="hub-server-url"
            :value="url"
            type="url"
            placeholder="Example: https://repoos.example.com"
            inputmode="url"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            :readonly="mode === 'edit'"
            enterkeyhint="go"
            @input="updateUrl(($event.target as HTMLInputElement).value)"
          />
          <button
            v-if="mode === 'add'"
            type="button"
            class="paste-url"
            aria-label="Paste server URL"
            data-testid="hub-paste-url"
            @click="pasteUrl"
          >
            <ClipboardPaste :size="18" />
          </button>
        </span>
      </label>
      <p v-if="error" class="form-error" role="alert">{{ error }}</p>
      <button
        v-if="saveAnywayAvailable"
        type="button"
        class="btn-ghost save-anyway"
        data-testid="hub-save-anyway"
        :disabled="busy"
        @click="emit('submit', true)"
      >
        Save anyway
      </button>
      <p v-if="pasteError" class="form-error" role="alert" data-testid="hub-paste-error">
        {{ pasteError }}
      </p>
      <p v-if="mode === 'edit'" class="hint">
        URL can't be changed here — delete and re-add to point elsewhere.
      </p>

      <div class="form-actions">
        <button
          v-if="mode === 'edit'"
          type="button"
          class="btn-ghost danger"
          data-testid="hub-delete-server"
          @click="emit('delete')"
        >
          Delete server
        </button>
        <button
          type="button"
          class="btn-primary"
          :disabled="busy"
          data-testid="hub-save-server"
          @click="emit('submit', false)"
        >
          {{ validating ? "Checking…" : mode === "add" ? "Save server" : "Done" }}
        </button>
      </div>
      <button
        type="button"
        class="cancel-form"
        data-testid="hub-cancel-server"
        @click="emit('back')"
      >
        Cancel
      </button>
    </div>
  </div>
</template>
