<script setup lang="ts">
import { onMounted, onUnmounted, ref, computed, watch } from "vue";
import { Settings } from "lucide-vue-next";
import { App } from "@capacitor/app";
import {
  init,
  servers,
  selectedId,
  selectServer,
  addServer,
  removeServer,
  renameServer,
  moveServer,
  setLock,
  lockSettings,
  lockSupported,
  loaded,
  designTheme,
  appearanceMode,
  reachability,
  refreshReachability,
  setDesignTheme,
  setAppearanceMode,
  discovery,
  discoveryLoading,
  discoverTailnet,
  toggleDiscovered,
  addSelectedDiscovered,
} from "./app-state";
import { openServer, onBrowserEvents } from "./browser";
import { lockOverlayShouldRemainOpen, verifyWithDeviceLock } from "./lock";
import { serverToOpenAfterLockRetry, type LockContext } from "./lock-context";
import type { ServerEntry } from "./types";
import HubLogo from "./components/HubLogo.vue";
import ServerListView from "./components/ServerListView.vue";
import SettingsView from "./components/SettingsView.vue";
import AddServerView from "./components/AddServerView.vue";
import TailnetDiscoveryView from "./components/TailnetDiscoveryView.vue";
import BottomSheet from "./components/BottomSheet.vue";
import DevUpdateDialog from "./components/DevUpdateDialog.vue";
import LockOverlay from "./components/LockOverlay.vue";
import { loadHubDevUpdateConfig, resolveShellPlatform } from "./platform";
import { fixtureInitialRoute, readHubFixture, readHubThemeFixture } from "./fixture";
import { applyThemesToDocument } from "./theme-core";
import { impactHeavy, impactLight } from "./haptics";
import { installHubBackButton, type HubRoute } from "./back-navigation";
import { errorAfterServerUrlInput } from "./form-validation";
import type { AppearanceMode, DesignThemeId } from "./theme";
import {
  checkForDevUpdate,
  openDevUpdateApk,
  snoozeDevUpdate,
  type DevUpdateManifest,
} from "./dev-updates";

type Route = HubRoute;
const route = ref<Route>("picker");
const refreshingReachability = ref(false);
const sheetServer = ref<ServerEntry | null>(null);
const sheetName = ref("");
const sheetError = ref("");

const formName = ref("");
const formUrl = ref("");
const formBusy = ref(false);
const formError = ref("");
const saveAnywayAvailable = ref(false);
const formValidating = ref(false);

const lockOpen = ref(false);
const lockContext = ref<LockContext | null>(null);
const platform = ref(resolveShellPlatform());

async function refreshServerList() {
  if (refreshingReachability.value) return;
  refreshingReachability.value = true;
  try {
    await refreshReachability();
  } finally {
    refreshingReachability.value = false;
  }
}
const appVersion = "0.1.0";
const buildCommit = __HUB_BUILD_COMMIT__ || "Unknown";
const installedCommit = ref(buildCommit);
const buildTime = __HUB_BUILD_TIME__ || "Unknown";
const devUpdate = ref<DevUpdateManifest | null>(null);
const devUpdateEnabled = ref(false);

const sheetOpen = computed(() => sheetServer.value !== null);

let disposeBackButton: (() => Promise<void>) | null = null;
let unmounted = false;

onMounted(async () => {
  document.documentElement.classList.add(`platform-${platform.value}`);
  // Android consumes the system back gesture once a listener exists, so map
  // every local Hub route explicitly instead of relying on WebView history.
  disposeBackButton = await installHubBackButton({
    platform: platform.value,
    subscribe: (listener) => App.addListener("backButton", listener),
    getState: () => ({
      route: route.value,
      sheetOpen: sheetOpen.value,
      lockOpen: lockOpen.value,
    }),
    handlers: {
      closeSheet,
      showPicker: backToPicker,
      exitApp: () => {
        void App.exitApp();
      },
    },
  });
  if (unmounted) await disposeBackButton();

  const fx = readHubFixture();
  const initial = fixtureInitialRoute(fx);
  if (initial === "settings") route.value = "settings";
  if (initial === "add") route.value = "add";
  if (initial === "discover") route.value = "discover";

  await init();
  const themeFixture = readHubThemeFixture();
  if (themeFixture) {
    designTheme.value = themeFixture.design;
    appearanceMode.value = themeFixture.appearance;
    applyThemesToDocument(themeFixture.design, themeFixture.appearance);
  }
  const updateConfig = await loadHubDevUpdateConfig();
  installedCommit.value = updateConfig.installedCommit;
  devUpdateEnabled.value = updateConfig.enabled;
  if (devUpdateEnabled.value)
    void checkForDevUpdate().then((update) => {
      devUpdate.value = update;
    });
  if (initial === "discover") await discoverTailnet();
  onBrowserEvents({ closed: () => undefined });
  if (lockSettings.value.enabled && lockSettings.value.scope === "reopen") {
    await gateLock({ kind: "reopen" });
  }
});

onUnmounted(() => {
  unmounted = true;
  void disposeBackButton?.();
});

async function gateLock(context: LockContext): Promise<boolean> {
  lockContext.value = context;
  lockOpen.value = true;
  const ok = await verifyWithDeviceLock("Unlock RepoOS Hub to continue");
  lockOpen.value = lockOverlayShouldRemainOpen(ok);
  if (ok) lockContext.value = null;
  return ok;
}

async function retryLock() {
  const context = lockContext.value;
  if (!context) return;
  const ok = await gateLock(context);
  const server = serverToOpenAfterLockRetry(context, ok);
  if (server) await openSelectedServer(server);
}

function cancelLock() {
  if (lockContext.value?.kind !== "server") return;
  lockContext.value = null;
  lockOpen.value = false;
}

async function openSelectedServer(server: ServerEntry) {
  await selectServer(server.id);
  await openServer(server.url);
}

async function checkDevUpdatesNow() {
  devUpdate.value = await checkForDevUpdate(true);
}

async function deferDevUpdate() {
  await snoozeDevUpdate();
  devUpdate.value = null;
}

async function onSelect(server: ServerEntry) {
  if (lockSettings.value.enabled && lockSettings.value.scope === "server") {
    const ok = await gateLock({ kind: "server", server });
    if (!ok) return;
  }
  await openSelectedServer(server);
}

function openSettings() {
  void impactLight();
  route.value = "settings";
}

function startAdd() {
  void impactLight();
  formName.value = "";
  formUrl.value = "";
  formError.value = "";
  saveAnywayAvailable.value = false;
  route.value = "add";
}

async function startDiscovery() {
  if (servers.value.length === 0) return;
  void impactLight();
  route.value = "discover";
  await discoverTailnet();
}

function onDiscoveryToggle(key: string) {
  toggleDiscovered(key);
}

async function onAddDiscovered() {
  await addSelectedDiscovered();
}

function openSheet(server: ServerEntry) {
  sheetServer.value = server;
  sheetName.value = server.name;
  sheetError.value = "";
}

function closeSheet() {
  sheetServer.value = null;
  sheetError.value = "";
}

function backToPicker() {
  route.value = "picker";
  formError.value = "";
}

// Editing the form or leaving it abandons the check in flight, so its answer
// can neither save an outdated address nor move the user to another screen.
let addAttempt = 0;
watch(
  [route, formUrl, formName],
  () => {
    addAttempt++;
    formBusy.value = false;
    formValidating.value = false;
  },
  { flush: "sync" },
);

async function submitAdd(saveAnyway = false) {
  formError.value = "";
  saveAnywayAvailable.value = false;
  if (!formUrl.value.trim()) {
    formError.value = "Enter a server URL.";
    return;
  }
  formBusy.value = true;
  formValidating.value = true;
  const attempt = ++addAttempt;
  const isCurrent = () => attempt === addAttempt;
  const res = await addServer(formName.value, formUrl.value, saveAnyway, isCurrent);
  if (!isCurrent()) return;
  formValidating.value = false;
  formBusy.value = false;
  if (res.error) {
    formError.value = res.error;
    saveAnywayAvailable.value = res.saveAnywayAvailable ?? false;
    return;
  }
  route.value = "picker";
}

async function saveSheet() {
  if (!sheetServer.value) return;
  const res = await renameServer(sheetServer.value.id, sheetName.value);
  if (res.error) {
    sheetError.value = res.error;
    return;
  }
  closeSheet();
}

async function deleteSheet() {
  if (!sheetServer.value) return;
  await removeServer(sheetServer.value.id);
  void impactHeavy();
  closeSheet();
}

async function onReorder(id: string, toIndex: number) {
  await moveServer(id, toIndex);
}

async function onDesignTheme(id: DesignThemeId) {
  void impactLight();
  await setDesignTheme(id);
}

async function onAppearanceMode(mode: AppearanceMode) {
  void impactLight();
  await setAppearanceMode(mode);
}

async function onLockEnabled(enabled: boolean) {
  lockSettings.value.enabled = enabled;
  await setLock({ ...lockSettings.value });
}

async function onLockScope(scope: "reopen" | "server") {
  lockSettings.value.scope = scope;
  await setLock({ ...lockSettings.value });
}
</script>

<template>
  <div class="shell" data-repoos-hub-shell :class="`platform-${platform}`">
    <header v-if="route === 'picker'" class="topbar">
      <div class="brand">
        <HubLogo />
        <span class="brand-name">RepoOS Hub</span>
      </div>
      <button
        type="button"
        class="icon-touch"
        :disabled="!loaded"
        aria-label="Settings"
        data-testid="hub-open-settings"
        @click="openSettings"
      >
        <Settings :size="22" stroke-width="2" />
      </button>
    </header>

    <LockOverlay
      :open="lockOpen"
      :cancelable="lockContext?.kind === 'server'"
      @retry="retryLock"
      @cancel="cancelLock"
    />

    <main class="main-pane">
      <ServerListView
        v-if="route === 'picker'"
        :servers="servers"
        :selected-id="selectedId"
        :reachability="reachability"
        :loaded="loaded"
        :platform="platform"
        :refreshing="refreshingReachability"
        @select="onSelect"
        @add="startAdd"
        @discover="startDiscovery"
        @edit="openSheet"
        @reorder="onReorder"
        @refresh="refreshServerList"
      />

      <TailnetDiscoveryView
        v-else-if="route === 'discover'"
        :busy="discoveryLoading"
        :trusted-name="discovery.trustedName"
        :trusted-url="discovery.trustedUrl"
        :message="discovery.message"
        :error="discovery.error"
        :servers="discovery.results"
        :selected="discovery.selected"
        :platform="platform"
        @back="backToPicker"
        @toggle="onDiscoveryToggle"
        @add="onAddDiscovered"
        @manual="startAdd"
      />

      <SettingsView
        v-else-if="route === 'settings'"
        :design-theme="designTheme"
        :appearance-mode="appearanceMode"
        :lock="lockSettings"
        :lock-supported="lockSupported"
        :platform="platform"
        :app-version="appVersion"
        :build-time="buildTime"
        :build-commit="buildCommit"
        :dev-update-enabled="devUpdateEnabled"
        :installed-commit="installedCommit"
        @check-dev-updates="checkDevUpdatesNow"
        @back="backToPicker"
        @update:design-theme="onDesignTheme"
        @update:appearance-mode="onAppearanceMode"
        @update:lock-enabled="onLockEnabled"
        @update:lock-scope="onLockScope"
      />

      <AddServerView
        v-else-if="route === 'add'"
        mode="add"
        :name="formName"
        :url="formUrl"
        :busy="formBusy"
        :validating="formValidating"
        :error="formError"
        :save-anyway-available="saveAnywayAvailable"
        :can-discover="servers.length > 0"
        :platform="platform"
        @back="backToPicker"
        @discover="startDiscovery"
        @update:name="(v) => (formName = v)"
        @update:url="
          (v) => {
            formUrl = v;
            saveAnywayAvailable = false;
            formError = errorAfterServerUrlInput(formError, v);
          }
        "
        @submit="submitAdd"
      />
    </main>

    <DevUpdateDialog
      v-if="devUpdate"
      :update="devUpdate"
      @download="openDevUpdateApk"
      @later="deferDevUpdate"
    />

    <BottomSheet :open="sheetOpen" title="Edit server" @close="closeSheet">
      <label class="field sheet-field">
        <span class="field-label">Display name</span>
        <input v-model="sheetName" type="text" autocomplete="off" />
      </label>
      <p v-if="sheetError" class="form-error" role="alert" data-testid="hub-sheet-error">
        {{ sheetError }}
      </p>
      <p v-if="sheetServer" class="hint">{{ sheetServer.url }}</p>
      <div class="sheet-actions">
        <button
          type="button"
          class="btn-ghost danger"
          data-testid="hub-sheet-delete"
          @click="deleteSheet"
        >
          Delete
        </button>
        <span class="spacer" />
        <button type="button" class="btn-primary" data-testid="hub-sheet-save" @click="saveSheet">
          Save
        </button>
      </div>
    </BottomSheet>
  </div>
</template>
