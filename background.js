/**
 * ZenFocus Portal — Background Service Worker
 *
 * Responsibilities:
 *  1. Track tab activity (last active timestamp per tab)
 *  2. Run periodic alarm to detect hibernating tabs
 *  3. Manage focus mode state and domain blocking via declarativeNetRequest
 *  4. Respond to messages from newtab.js and blocked.js
 */

// ============================================================
//  Constants
// ============================================================
const ALARM_CHECK_HIBERNATION = 'zf-check-hibernation';
const ALARM_FOCUS_END = 'zf-focus-end';
const HIBERNATION_CHECK_INTERVAL = 1; // minutes
const DEFAULT_BLOCKED_DOMAINS = [
  'twitter.com', 'x.com', 'youtube.com', 'reddit.com',
  'facebook.com', 'instagram.com', 'tiktok.com',
  'twitch.tv', 'discord.com', 'netflix.com'
];
const BLOCKING_RULE_ID_OFFSET = 10000;

// ============================================================
//  Installation / Startup
// ============================================================
chrome.runtime.onInstalled.addListener(async (details) => {
  // Initialize default settings on first install
  if (details.reason === 'install') {
    await chrome.storage.local.set({
      tabActivity: {},
      tabPositions: {},
      tabGroups: {},
      focusState: {
        active: false,
        startTime: null,
        duration: 25 * 60, // seconds
        selectedSound: 'rain'
      },
      settings: {
        blockedDomains: DEFAULT_BLOCKED_DOMAINS,
        hibernationTimeout: 30 // minutes
      }
    });
  }

  // Start the hibernation check alarm
  chrome.alarms.create(ALARM_CHECK_HIBERNATION, {
    periodInMinutes: HIBERNATION_CHECK_INTERVAL
  });
});

// Also create alarm on startup (survives service worker restarts)
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create(ALARM_CHECK_HIBERNATION, {
    periodInMinutes: HIBERNATION_CHECK_INTERVAL
  });
});

// ============================================================
//  Tab Activity Tracking
// ============================================================

/**
 * Record that a tab was just active.
 */
async function recordTabActivity(tabId) {
  const { tabActivity = {} } = await chrome.storage.local.get('tabActivity');
  tabActivity[tabId] = Date.now();
  await chrome.storage.local.set({ tabActivity });
}

// When a tab becomes active
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  await recordTabActivity(activeInfo.tabId);
});

// When a tab navigates or loads
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status === 'complete' || changeInfo.url) {
    await recordTabActivity(tabId);
  }
});

// Clean up removed tabs
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const data = await chrome.storage.local.get(['tabActivity', 'tabPositions', 'tabGroups']);
  const activity = data.tabActivity || {};
  const positions = data.tabPositions || {};
  const groups = data.tabGroups || {};

  delete activity[tabId];
  delete positions[tabId];

  // Remove from any groups
  for (const gid of Object.keys(groups)) {
    const group = groups[gid];
    if (group.tabIds) {
      group.tabIds = group.tabIds.filter(id => id !== tabId);
      if (group.tabIds.length < 2) {
        delete groups[gid];
      }
    }
  }

  await chrome.storage.local.set({
    tabActivity: activity,
    tabPositions: positions,
    tabGroups: groups
  });
});

// ============================================================
//  Hibernation Check (Alarm Handler)
// ============================================================
chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_CHECK_HIBERNATION) {
    // Nothing to do here — the newtab page reads tabActivity from
    // storage and visually dims tabs. The background just keeps
    // activity timestamps fresh.
    //
    // However, we do clean up stale entries for closed tabs.
    const { tabActivity = {} } = await chrome.storage.local.get('tabActivity');
    const allTabs = await chrome.tabs.query({});
    const openTabIds = new Set(allTabs.map(t => t.id));

    let changed = false;
    for (const idStr of Object.keys(tabActivity)) {
      if (!openTabIds.has(Number(idStr))) {
        delete tabActivity[idStr];
        changed = true;
      }
    }

    if (changed) {
      await chrome.storage.local.set({ tabActivity });
    }
  }

  if (alarm.name === ALARM_FOCUS_END) {
    await endFocusSession();
  }
});

// ============================================================
//  Focus Mode — Domain Blocking
// ============================================================

/**
 * Enable blocking by adding dynamic declarativeNetRequest rules
 * that redirect blocked domains to the extension's blocked.html page.
 */
async function enableBlocking(domains) {
  // Remove any existing dynamic rules first
  await disableBlocking();

  const rules = domains.map((domain, index) => ({
    id: BLOCKING_RULE_ID_OFFSET + index,
    priority: 1,
    action: {
      type: 'redirect',
      redirect: {
        extensionPath: '/blocked.html'
      }
    },
    condition: {
      urlFilter: `||${domain}`,
      resourceTypes: ['main_frame']
    }
  }));

  if (rules.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      addRules: rules
    });
  }
}

/**
 * Disable all dynamic blocking rules.
 */
async function disableBlocking() {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const idsToRemove = existing.map(r => r.id);
  if (idsToRemove.length > 0) {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: idsToRemove
    });
  }
}

/**
 * Start a focus session.
 */
async function startFocusSession(duration, selectedSound) {
  const { settings = {} } = await chrome.storage.local.get('settings');
  const domains = settings.blockedDomains || DEFAULT_BLOCKED_DOMAINS;

  const focusState = {
    active: true,
    startTime: Date.now(),
    duration: duration, // in seconds
    selectedSound: selectedSound || 'rain'
  };

  await chrome.storage.local.set({ focusState });
  await enableBlocking(domains);

  // Set an alarm to auto-end the session
  chrome.alarms.create(ALARM_FOCUS_END, {
    delayInMinutes: duration / 60
  });
}

/**
 * End the focus session.
 */
async function endFocusSession() {
  const focusState = {
    active: false,
    startTime: null,
    duration: 25 * 60,
    selectedSound: 'rain'
  };

  await chrome.storage.local.set({ focusState });
  await disableBlocking();
  chrome.alarms.clear(ALARM_FOCUS_END);

  // Notify with a browser notification
  try {
    chrome.notifications.create('focus-complete', {
      type: 'basic',
      iconUrl: 'icon128.png',
      title: 'Focus Session Complete',
      message: 'Great work! Your focus session has ended. Time for a break.',
      priority: 2
    });
  } catch (e) {
    // notifications permission might not be available — that's fine
  }
}

// ============================================================
//  Message Handler (from newtab.js and blocked.js)
// ============================================================
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'startFocusSession': {
          await startFocusSession(message.duration, message.selectedSound);
          sendResponse({ success: true });
          break;
        }

        case 'endFocusSession': {
          await endFocusSession();
          sendResponse({ success: true });
          break;
        }

        case 'getFocusState': {
          const { focusState } = await chrome.storage.local.get('focusState');
          sendResponse({ focusState: focusState || { active: false } });
          break;
        }

        case 'getTabActivity': {
          const { tabActivity } = await chrome.storage.local.get('tabActivity');
          sendResponse({ tabActivity: tabActivity || {} });
          break;
        }

        case 'getSettings': {
          const { settings } = await chrome.storage.local.get('settings');
          sendResponse({
            settings: settings || {
              blockedDomains: DEFAULT_BLOCKED_DOMAINS,
              hibernationTimeout: 30
            }
          });
          break;
        }

        case 'updateSettings': {
          const { settings: current = {} } = await chrome.storage.local.get('settings');
          const updated = { ...current, ...message.settings };
          await chrome.storage.local.set({ settings: updated });

          // If focus mode is active and domains changed, update blocking rules
          const { focusState } = await chrome.storage.local.get('focusState');
          if (focusState && focusState.active && message.settings.blockedDomains) {
            await enableBlocking(message.settings.blockedDomains);
          }

          sendResponse({ success: true, settings: updated });
          break;
        }

        case 'recordActivity': {
          if (message.tabId) {
            await recordTabActivity(message.tabId);
          }
          sendResponse({ success: true });
          break;
        }

        default:
          sendResponse({ error: 'Unknown message type' });
      }
    } catch (err) {
      console.error('[ZenFocus BG] Error handling message:', err);
      sendResponse({ error: err.message });
    }
  })();

  // Return true to indicate async response
  return true;
});

// ============================================================
//  Initialize activity for all existing tabs on service worker start
// ============================================================
(async () => {
  const { tabActivity = {} } = await chrome.storage.local.get('tabActivity');
  const tabs = await chrome.tabs.query({});
  const now = Date.now();

  let updated = false;
  for (const tab of tabs) {
    if (!tabActivity[tab.id]) {
      tabActivity[tab.id] = now;
      updated = true;
    }
  }

  if (updated) {
    await chrome.storage.local.set({ tabActivity });
  }
})();
