/**
 * ZenFocus Portal — New Tab Page Logic
 *
 * Modules:
 *  1. Starfield — animated particle background
 *  2. Clock & Greeting
 *  3. Tab Manager — fetch, render, and sync tab orbs
 *  4. Drag & Drop — full drag implementation with visual feedback
 *  5. Auto-Grouping — proximity-based constellation grouping
 *  6. Hibernation — dims inactive tabs
 *  7. Focus Mode — ambient audio, timer, and domain blocking
 *  8. Settings — blocked domains & hibernation config
 *  9. Persistence — save/load positions and groups
 */
(function () {
  'use strict';

  // ============================================================
  //  Constants
  // ============================================================
  const SNAP_DISTANCE = 130;
  const ORB_SIZE = 88;
  const GROUP_PADDING = 40;
  const MIN_FOCUS_DURATION = 5;    // minutes
  const MAX_FOCUS_DURATION = 120;
  const FOCUS_STEP = 5;

  // ============================================================
  //  State
  // ============================================================
  let allTabs = [];
  let tabPositions = {};
  let tabGroups = {};         // { groupId: { name, tabIds: [], collapsed, color } }
  let tabActivity = {};       // { tabId: timestamp }
  let settings = {
    blockedDomains: [],
    hibernationTimeout: 30
  };
  let focusState = { active: false, startTime: null, duration: 25 * 60, selectedSound: 'rain' };
  let focusDurationMinutes = 25;
  let selectedSound = 'rain';
  let focusTimerInterval = null;

  // Drag state
  let dragState = null; // { tabId, orbEl, offsetX, offsetY, startX, startY }

  // Audio state
  let audioCtx = null;
  let audioNodes = null; // { source, gain, filter }

  // ============================================================
  //  DOM References
  // ============================================================
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const canvasContainer = $('#canvas-container');
  const starfieldCanvas = $('#starfield');
  const focusBgOverlay = $('#focus-bg-overlay');
  const clockEl = $('#clock');
  const dateEl = $('#date-display');
  const greetingEl = $('#greeting');
  const tabCountNum = $('#tab-count-number');
  const focusPanel = $('#focus-panel');
  const focusToggle = $('#focus-toggle');
  const focusControls = $('#focus-controls');
  const focusActive = $('#focus-active');
  const focusDurationVal = $('#focus-duration-value');
  const timerMinus = $('#timer-minus');
  const timerPlus = $('#timer-plus');
  const focusStartBtn = $('#focus-start-btn');
  const focusStopBtn = $('#focus-stop-btn');
  const activeTimer = $('#active-timer');
  const activeTimerProgress = $('#active-timer-progress');
  const settingsToggle = $('#settings-toggle');
  const settingsPanel = $('#settings-panel');
  const blockedDomainsList = $('#blocked-domains-list');
  const newDomainInput = $('#new-domain-input');
  const addDomainBtn = $('#add-domain-btn');
  const hibernationTimeout = $('#hibernation-timeout');
  const groupNamePopup = $('#group-name-popup');
  const groupNameInput = $('#group-name-input');
  const snapIndicator = $('#snap-indicator');
  const volumeSlider = $('#volume-slider');

  // ============================================================
  //  1. STARFIELD
  // ============================================================
  function initStarfield() {
    const canvas = starfieldCanvas;
    const ctx = canvas.getContext('2d');
    let stars = [];
    let animId = null;

    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      generateStars();
    }

    function generateStars() {
      stars = [];
      const count = Math.floor((canvas.width * canvas.height) / 6000);
      for (let i = 0; i < count; i++) {
        stars.push({
          x: Math.random() * canvas.width,
          y: Math.random() * canvas.height,
          r: Math.random() * 1.4 + 0.3,
          baseAlpha: Math.random() * 0.6 + 0.15,
          speed: Math.random() * 0.015 + 0.003,
          phase: Math.random() * Math.PI * 2
        });
      }
    }

    function draw(time) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const s of stars) {
        const alpha = s.baseAlpha + Math.sin(time * s.speed + s.phase) * 0.15;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(200, 210, 255, ${Math.max(0.05, Math.min(1, alpha))})`;
        ctx.fill();
      }
      animId = requestAnimationFrame(draw);
    }

    window.addEventListener('resize', resize);
    resize();
    draw(0);
  }

  // ============================================================
  //  2. CLOCK & GREETING
  // ============================================================
  function updateClock() {
    const now = new Date();
    const h = now.getHours();
    const m = now.getMinutes();
    clockEl.textContent = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

    const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    dateEl.textContent = `${days[now.getDay()]}, ${months[now.getMonth()]} ${now.getDate()}`;

    let greeting;
    if (h < 5) greeting = 'Night owl mode 🦉';
    else if (h < 12) greeting = 'Good morning ☀️';
    else if (h < 17) greeting = 'Good afternoon 🌤️';
    else if (h < 21) greeting = 'Good evening 🌅';
    else greeting = 'Good night 🌙';
    greetingEl.textContent = greeting;
  }

  // ============================================================
  //  3. TAB MANAGER
  // ============================================================

  /**
   * Get favicon URL for a tab.
   */
  function getFaviconUrl(tab) {
    if (tab.favIconUrl && !tab.favIconUrl.startsWith('chrome://')) {
      return tab.favIconUrl;
    }
    // Use Chrome's built-in favicon API
    try {
      return `chrome-extension://${chrome.runtime.id}/_favicon/?pageUrl=${encodeURIComponent(tab.url || '')}&size=32`;
    } catch {
      return null;
    }
  }

  /**
   * Check if a tab is a "system" tab we should skip rendering.
   */
  function isSystemTab(tab) {
    if (!tab.url) return true;
    const url = tab.url;
    return (
      url.startsWith('chrome://') ||
      url.startsWith('chrome-extension://') ||
      url.startsWith('edge://') ||
      url.startsWith('about:') ||
      url.startsWith('devtools://')
    );
  }

  /**
   * Calculate initial grid positions for tabs without saved positions.
   */
  function calculateInitialPositions(tabs) {
    const cols = Math.max(1, Math.ceil(Math.sqrt(tabs.length)));
    const spacing = ORB_SIZE + 55;
    const totalWidth = cols * spacing;
    const startX = (window.innerWidth - totalWidth) / 2 + spacing / 2;
    const startY = 180;

    const positions = {};
    tabs.forEach((tab, i) => {
      if (!tabPositions[tab.id]) {
        const col = i % cols;
        const row = Math.floor(i / cols);
        positions[tab.id] = {
          x: startX + col * spacing + (Math.random() - 0.5) * 16,
          y: startY + row * spacing + (Math.random() - 0.5) * 16
        };
      }
    });
    return positions;
  }

  /**
   * Fetch all tabs and render orbs.
   */
  async function loadTabs() {
    allTabs = await chrome.tabs.query({});
    allTabs = allTabs.filter(t => !isSystemTab(t));
    tabCountNum.textContent = allTabs.length;

    // Assign positions to tabs without saved positions
    const newPositions = calculateInitialPositions(
      allTabs.filter(t => !tabPositions[t.id])
    );
    Object.assign(tabPositions, newPositions);

    renderAllOrbs();
  }

  /**
   * Render all tab orbs on the canvas.
   */
  function renderAllOrbs() {
    // Remove existing orbs
    canvasContainer.querySelectorAll('.tab-orb').forEach(el => el.remove());
    canvasContainer.querySelectorAll('.tab-group').forEach(el => el.remove());

    // Render each tab
    for (const tab of allTabs) {
      createOrbElement(tab);
    }

    // Render groups
    renderGroups();

    // Apply hibernation state
    updateHibernationVisuals();
  }

  /**
   * Create a single orb DOM element for a tab.
   */
  function createOrbElement(tab) {
    const pos = tabPositions[tab.id] || { x: 100, y: 100 };

    const orb = document.createElement('div');
    orb.className = 'tab-orb';
    orb.dataset.tabId = tab.id;
    orb.style.left = `${pos.x}px`;
    orb.style.top = `${pos.y}px`;
    orb.style.animationDelay = `${Math.random() * 0.3}s`;

    if (tab.pinned) orb.classList.add('pinned');

    // Orb circle
    const circle = document.createElement('div');
    circle.className = 'orb-circle';

    // Favicon
    const faviconUrl = getFaviconUrl(tab);
    if (faviconUrl) {
      const img = document.createElement('img');
      img.className = 'orb-favicon';
      img.src = faviconUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.onerror = () => {
        img.style.display = 'none';
        const fallback = document.createElement('span');
        fallback.className = 'orb-favicon fallback';
        fallback.textContent = getEmojiForUrl(tab.url);
        circle.appendChild(fallback);
      };
      circle.appendChild(img);
    } else {
      const fallback = document.createElement('span');
      fallback.className = 'orb-favicon fallback';
      fallback.textContent = getEmojiForUrl(tab.url);
      circle.appendChild(fallback);
    }

    // Sleep icon (shown when hibernating)
    const sleepIcon = document.createElement('span');
    sleepIcon.className = 'orb-sleep-icon';
    sleepIcon.textContent = '💤';
    circle.appendChild(sleepIcon);

    // Close button
    const closeBtn = document.createElement('button');
    closeBtn.className = 'orb-close';
    closeBtn.innerHTML = '✕';
    closeBtn.title = 'Close tab';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      chrome.tabs.remove(tab.id);
    });
    circle.appendChild(closeBtn);

    orb.appendChild(circle);

    // Title
    const title = document.createElement('span');
    title.className = 'orb-title';
    title.textContent = tab.title || 'Untitled';
    title.title = tab.title || '';
    orb.appendChild(title);

    // Click to switch to tab (only if it wasn't a drag)
    let clickSuppressed = false;
    orb.addEventListener('mouseup', () => {
      if (dragState && dragState.hasMoved) {
        clickSuppressed = true;
      }
    });
    orb.addEventListener('click', (e) => {
      if (clickSuppressed) {
        clickSuppressed = false;
        return;
      }
      chrome.tabs.update(tab.id, { active: true });
      chrome.windows.update(tab.windowId, { focused: true });
    });

    // Setup drag
    setupDrag(orb, tab.id);

    canvasContainer.appendChild(orb);
    return orb;
  }

  /**
   * Get a fallback emoji for a URL.
   */
  function getEmojiForUrl(url) {
    if (!url) return '🌐';
    if (url.includes('github')) return '🐙';
    if (url.includes('google')) return '🔍';
    if (url.includes('stackoverflow')) return '📚';
    if (url.includes('youtube')) return '▶️';
    if (url.includes('twitter') || url.includes('x.com')) return '🐦';
    if (url.includes('reddit')) return '🤖';
    if (url.includes('wikipedia')) return '📖';
    if (url.includes('amazon')) return '📦';
    if (url.includes('linkedin')) return '💼';
    if (url.includes('slack')) return '💬';
    if (url.includes('notion')) return '📝';
    if (url.includes('figma')) return '🎨';
    if (url.includes('localhost')) return '🛠️';
    return '🌐';
  }

  /**
   * Update a single orb when tab info changes.
   */
  function updateOrb(tabId, tab) {
    const orbEl = canvasContainer.querySelector(`[data-tab-id="${tabId}"]`);
    if (!orbEl) {
      // New tab — add it
      if (!isSystemTab(tab)) {
        if (!tabPositions[tab.id]) {
          tabPositions[tab.id] = {
            x: 100 + Math.random() * (window.innerWidth - 300),
            y: 150 + Math.random() * (window.innerHeight - 400)
          };
        }
        createOrbElement(tab);
        allTabs.push(tab);
        tabCountNum.textContent = allTabs.length;
      }
      return;
    }

    // Update title
    const titleEl = orbEl.querySelector('.orb-title');
    if (titleEl && tab.title) {
      titleEl.textContent = tab.title;
      titleEl.title = tab.title;
    }

    // Update favicon
    const imgEl = orbEl.querySelector('.orb-favicon');
    if (imgEl && imgEl.tagName === 'IMG') {
      const newFav = getFaviconUrl(tab);
      if (newFav) imgEl.src = newFav;
    }
  }

  /**
   * Remove an orb when a tab is closed.
   */
  function removeOrb(tabId) {
    const orbEl = canvasContainer.querySelector(`[data-tab-id="${tabId}"]`);
    if (orbEl) {
      orbEl.style.transform = 'scale(0)';
      orbEl.style.opacity = '0';
      setTimeout(() => orbEl.remove(), 350);
    }
    allTabs = allTabs.filter(t => t.id !== tabId);
    delete tabPositions[tabId];
    tabCountNum.textContent = allTabs.length;

    // Remove from groups
    for (const gid of Object.keys(tabGroups)) {
      const g = tabGroups[gid];
      g.tabIds = g.tabIds.filter(id => id !== tabId);
      if (g.tabIds.length < 2) {
        delete tabGroups[gid];
      }
    }
    renderGroups();
    saveState();
  }

  // ============================================================
  //  4. DRAG & DROP
  // ============================================================
  function setupDrag(orbEl, tabId) {
    orbEl.addEventListener('mousedown', (e) => {
      if (e.target.closest('.orb-close')) return;
      e.preventDefault();

      const rect = orbEl.getBoundingClientRect();

      dragState = {
        tabId,
        orbEl,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top,
        startX: e.clientX,
        startY: e.clientY,
        hasMoved: false
      };

      orbEl.classList.add('dragging');
      orbEl.style.zIndex = '100';
    });

    // Global handlers are set up once in init
  }

  function handleMouseMove(e) {
    if (!dragState) return;

    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      dragState.hasMoved = true;
    }

    const x = e.clientX - dragState.offsetX;
    const y = e.clientY - dragState.offsetY;

    dragState.orbEl.style.left = `${x}px`;
    dragState.orbEl.style.top = `${y}px`;

    // Check proximity for snap indicator
    showSnapPreview(dragState.tabId, x + ORB_SIZE / 2, y + ORB_SIZE / 2);
  }

  function handleMouseUp(e) {
    if (!dragState) return;

    const { tabId, orbEl, hasMoved } = dragState;
    orbEl.classList.remove('dragging');
    orbEl.style.zIndex = '';

    const x = parseFloat(orbEl.style.left);
    const y = parseFloat(orbEl.style.top);

    // Save position
    tabPositions[tabId] = { x, y };

    // Check for group snapping
    if (hasMoved) {
      handleGroupSnapping(tabId, x + ORB_SIZE / 2, y + ORB_SIZE / 2);
    }

    hideSnapPreview();
    dragState = null;
    saveState();
  }

  // ============================================================
  //  5. AUTO-GROUPING CONSTELLATIONS
  // ============================================================

  /**
   * Get all tab IDs near a position (excluding a specific tab).
   */
  function findNearbyTabs(cx, cy, excludeTabId) {
    const nearby = [];
    for (const tab of allTabs) {
      if (tab.id === excludeTabId) continue;
      const pos = tabPositions[tab.id];
      if (!pos) continue;
      const tx = pos.x + ORB_SIZE / 2;
      const ty = pos.y + ORB_SIZE / 2;
      const dist = Math.hypot(cx - tx, cy - ty);
      if (dist < SNAP_DISTANCE) {
        nearby.push(tab.id);
      }
    }
    return nearby;
  }

  /**
   * Find which group a tab belongs to.
   */
  function findGroupForTab(tabId) {
    for (const [gid, group] of Object.entries(tabGroups)) {
      if (group.tabIds.includes(tabId)) return gid;
    }
    return null;
  }

  /**
   * Show a dashed indicator when a tab is near others while dragging.
   */
  function showSnapPreview(dragTabId, cx, cy) {
    const nearby = findNearbyTabs(cx, cy, dragTabId);

    if (nearby.length === 0) {
      hideSnapPreview();
      return;
    }

    // Calculate bounding box of nearby + drag position
    const allPoints = [{ x: cx, y: cy }];
    for (const tid of nearby) {
      const p = tabPositions[tid];
      if (p) allPoints.push({ x: p.x + ORB_SIZE / 2, y: p.y + ORB_SIZE / 2 });
    }

    const bounds = getBoundingBox(allPoints);
    snapIndicator.classList.remove('hidden');
    snapIndicator.style.left = `${bounds.x - GROUP_PADDING}px`;
    snapIndicator.style.top = `${bounds.y - GROUP_PADDING}px`;
    snapIndicator.style.width = `${bounds.w + GROUP_PADDING * 2}px`;
    snapIndicator.style.height = `${bounds.h + GROUP_PADDING * 2}px`;
  }

  function hideSnapPreview() {
    snapIndicator.classList.add('hidden');
  }

  /**
   * Handle group creation/joining when a tab is dropped near others.
   */
  function handleGroupSnapping(tabId, cx, cy) {
    const nearby = findNearbyTabs(cx, cy, tabId);
    if (nearby.length === 0) {
      // Maybe remove from current group
      removeTabFromGroup(tabId);
      return;
    }

    // Check if any nearby tab is already in a group
    let existingGroupId = null;
    for (const nid of nearby) {
      const gid = findGroupForTab(nid);
      if (gid) {
        existingGroupId = gid;
        break;
      }
    }

    // Also check if the dragged tab is already in a group
    const currentGroupId = findGroupForTab(tabId);

    if (existingGroupId) {
      // Add to existing group
      if (currentGroupId && currentGroupId !== existingGroupId) {
        removeTabFromGroup(tabId);
      }
      if (!tabGroups[existingGroupId].tabIds.includes(tabId)) {
        tabGroups[existingGroupId].tabIds.push(tabId);
      }
    } else {
      // Create new group
      if (currentGroupId) removeTabFromGroup(tabId);

      const newGroupId = 'g-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6);
      const groupColors = ['#00f5ff', '#8b5cf6', '#ec4899', '#f59e0b', '#10b981', '#6366f1'];
      tabGroups[newGroupId] = {
        name: 'New Group',
        tabIds: [tabId, ...nearby],
        collapsed: false,
        color: groupColors[Object.keys(tabGroups).length % groupColors.length]
      };

      // Show name popup
      showGroupNamePopup(newGroupId);
    }

    renderGroups();
    saveState();
  }

  /**
   * Remove a tab from its group. Dissolve the group if < 2 members.
   */
  function removeTabFromGroup(tabId) {
    const gid = findGroupForTab(tabId);
    if (!gid) return;

    tabGroups[gid].tabIds = tabGroups[gid].tabIds.filter(id => id !== tabId);
    if (tabGroups[gid].tabIds.length < 2) {
      delete tabGroups[gid];
    }
    renderGroups();
  }

  /**
   * Calculate bounding box for a set of center points.
   */
  function getBoundingBox(points) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
    return {
      x: minX - ORB_SIZE / 2,
      y: minY - ORB_SIZE / 2,
      w: maxX - minX + ORB_SIZE,
      h: maxY - minY + ORB_SIZE + 20 // extra for title
    };
  }

  /**
   * Render all group rings/headers.
   */
  function renderGroups() {
    // Remove existing group elements
    canvasContainer.querySelectorAll('.tab-group').forEach(el => el.remove());

    for (const [gid, group] of Object.entries(tabGroups)) {
      if (group.tabIds.length < 2) continue;

      // Gather positions
      const points = group.tabIds
        .map(tid => tabPositions[tid])
        .filter(Boolean)
        .map(p => ({ x: p.x + ORB_SIZE / 2, y: p.y + ORB_SIZE / 2 }));

      if (points.length < 2) continue;

      const bounds = getBoundingBox(points);

      const groupEl = document.createElement('div');
      groupEl.className = 'tab-group';
      groupEl.dataset.groupId = gid;
      groupEl.style.left = `${bounds.x - GROUP_PADDING}px`;
      groupEl.style.top = `${bounds.y - GROUP_PADDING}px`;
      groupEl.style.width = `${bounds.w + GROUP_PADDING * 2}px`;
      groupEl.style.height = `${bounds.h + GROUP_PADDING * 2}px`;

      // Glowing ring
      const ring = document.createElement('div');
      ring.className = 'group-ring';
      ring.style.inset = '0';
      ring.style.borderColor = group.color + '40';
      ring.style.color = group.color;
      ring.style.boxShadow = `inset 0 0 40px ${group.color}10`;
      groupEl.appendChild(ring);

      // Header with name and collapse button
      const header = document.createElement('div');
      header.className = 'group-header';

      const name = document.createElement('span');
      name.className = 'group-name';
      name.textContent = group.name;
      name.style.color = group.color;
      name.addEventListener('click', (e) => {
        e.stopPropagation();
        showGroupNamePopup(gid);
      });
      header.appendChild(name);

      const collapseBtn = document.createElement('button');
      collapseBtn.className = 'group-collapse-btn';
      collapseBtn.textContent = group.collapsed ? '▸' : '▾';
      collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleGroupCollapse(gid);
      });
      header.appendChild(collapseBtn);

      groupEl.appendChild(header);
      canvasContainer.appendChild(groupEl);
    }
  }

  /**
   * Toggle group collapse state.
   */
  function toggleGroupCollapse(gid) {
    const group = tabGroups[gid];
    if (!group) return;

    group.collapsed = !group.collapsed;

    // Show/hide member orbs
    for (const tid of group.tabIds) {
      const orbEl = canvasContainer.querySelector(`[data-tab-id="${tid}"]`);
      if (orbEl) {
        if (group.collapsed) {
          // Hide all but first
          if (tid !== group.tabIds[0]) {
            orbEl.style.opacity = '0';
            orbEl.style.pointerEvents = 'none';
            orbEl.style.transform = 'scale(0.3)';
          }
        } else {
          orbEl.style.opacity = '';
          orbEl.style.pointerEvents = '';
          orbEl.style.transform = '';
        }
      }
    }

    renderGroups();
    saveState();
  }

  /**
   * Show group name editing popup.
   */
  function showGroupNamePopup(gid) {
    const group = tabGroups[gid];
    if (!group) return;

    // Position near the group
    const firstTabPos = tabPositions[group.tabIds[0]];
    if (!firstTabPos) return;

    groupNamePopup.classList.remove('hidden');
    groupNamePopup.style.left = `${firstTabPos.x}px`;
    groupNamePopup.style.top = `${firstTabPos.y - 60}px`;
    groupNameInput.value = group.name === 'New Group' ? '' : group.name;
    groupNameInput.focus();

    const handleDone = () => {
      const newName = groupNameInput.value.trim() || 'Unnamed';
      group.name = newName;
      groupNamePopup.classList.add('hidden');
      renderGroups();
      saveState();
      groupNameInput.removeEventListener('blur', handleDone);
      groupNameInput.removeEventListener('keydown', handleKey);
    };

    const handleKey = (e) => {
      if (e.key === 'Enter') handleDone();
      if (e.key === 'Escape') {
        groupNamePopup.classList.add('hidden');
        groupNameInput.removeEventListener('blur', handleDone);
        groupNameInput.removeEventListener('keydown', handleKey);
      }
    };

    groupNameInput.addEventListener('blur', handleDone);
    groupNameInput.addEventListener('keydown', handleKey);
  }

  // ============================================================
  //  6. HIBERNATION
  // ============================================================
  async function updateHibernationVisuals() {
    const response = await chrome.runtime.sendMessage({ type: 'getTabActivity' });
    tabActivity = response.tabActivity || {};

    const now = Date.now();
    const timeout = settings.hibernationTimeout * 60 * 1000;

    for (const tab of allTabs) {
      const orbEl = canvasContainer.querySelector(`[data-tab-id="${tab.id}"]`);
      if (!orbEl) continue;

      const lastActive = tabActivity[tab.id] || now;
      const elapsed = now - lastActive;

      if (elapsed > timeout) {
        orbEl.classList.add('hibernating');
      } else {
        orbEl.classList.remove('hibernating');
      }
    }
  }

  // ============================================================
  //  7. FOCUS MODE
  // ============================================================

  /**
   * Initialize ambient audio using Web Audio API.
   * Generates different noise types for different "sounds".
   */
  function initAudioContext() {
    if (audioCtx) return;
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }

  /**
   * Generate noise buffer.
   */
  function generateNoiseBuffer(type) {
    const sampleRate = audioCtx.sampleRate;
    const duration = 4; // seconds, will loop
    const length = sampleRate * duration;
    const buffer = audioCtx.createBuffer(2, length, sampleRate);

    for (let channel = 0; channel < 2; channel++) {
      const data = buffer.getChannelData(channel);
      let lastOut = 0;
      let lastOut2 = 0;

      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;

        switch (type) {
          case 'rain': {
            // Brown noise — sounds like rain
            lastOut = (lastOut + (0.02 * white)) / 1.02;
            data[i] = lastOut * 3.5;
            // Add occasional "droplet" clicks
            if (Math.random() < 0.0003) {
              data[i] += (Math.random() - 0.5) * 0.15;
            }
            break;
          }
          case 'waves': {
            // Pink-ish noise modulated with slow sine — ocean-like
            lastOut = (lastOut + (0.05 * white)) / 1.05;
            const mod = 0.5 + 0.5 * Math.sin(i / sampleRate * 0.15 * Math.PI * 2);
            data[i] = lastOut * 3.0 * mod;
            break;
          }
          case 'white': {
            // Soft white noise
            data[i] = white * 0.3;
            break;
          }
          default:
            data[i] = 0;
        }
      }
    }
    return buffer;
  }

  /**
   * Start playing ambient audio.
   */
  function startAudio(type) {
    stopAudio();
    if (type === 'silence') return;

    initAudioContext();

    const buffer = generateNoiseBuffer(type);
    const source = audioCtx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    // Filters for shaping
    const lowpass = audioCtx.createBiquadFilter();
    lowpass.type = 'lowpass';

    switch (type) {
      case 'rain':
        lowpass.frequency.value = 800;
        lowpass.Q.value = 0.7;
        break;
      case 'waves':
        lowpass.frequency.value = 500;
        lowpass.Q.value = 0.5;
        break;
      case 'white':
        lowpass.frequency.value = 4000;
        lowpass.Q.value = 0.3;
        break;
    }

    const gain = audioCtx.createGain();
    const vol = parseInt(volumeSlider.value) / 100;
    gain.gain.value = vol * 0.5;

    source.connect(lowpass);
    lowpass.connect(gain);
    gain.connect(audioCtx.destination);

    // Fade in
    gain.gain.setValueAtTime(0, audioCtx.currentTime);
    gain.gain.linearRampToValueAtTime(vol * 0.5, audioCtx.currentTime + 1.5);

    source.start();

    audioNodes = { source, gain, filter: lowpass };
  }

  /**
   * Stop ambient audio.
   */
  function stopAudio() {
    if (audioNodes) {
      try {
        audioNodes.gain.gain.linearRampToValueAtTime(0, audioCtx.currentTime + 0.5);
        setTimeout(() => {
          try { audioNodes.source.stop(); } catch { }
          audioNodes = null;
        }, 600);
      } catch {
        audioNodes = null;
      }
    }
  }

  /**
   * Start a focus session.
   */
  async function startFocusSession() {
    const durationSec = focusDurationMinutes * 60;

    await chrome.runtime.sendMessage({
      type: 'startFocusSession',
      duration: durationSec,
      selectedSound
    });

    focusState = {
      active: true,
      startTime: Date.now(),
      duration: durationSec,
      selectedSound
    };

    // UI transition
    focusBgOverlay.classList.add('active');
    focusControls.classList.add('hidden');
    focusActive.classList.remove('hidden');
    focusToggle.classList.add('hidden');

    // Start audio
    startAudio(selectedSound);

    // Start timer
    startFocusTimer();
  }

  /**
   * End the focus session.
   */
  async function endFocusSession() {
    await chrome.runtime.sendMessage({ type: 'endFocusSession' });

    focusState.active = false;
    focusBgOverlay.classList.remove('active');
    focusActive.classList.add('hidden');
    focusControls.classList.add('hidden');
    focusToggle.classList.remove('hidden');

    stopAudio();
    stopFocusTimer();
  }

  /**
   * Start the focus timer countdown.
   */
  function startFocusTimer() {
    stopFocusTimer();

    focusTimerInterval = setInterval(() => {
      if (!focusState.active) {
        stopFocusTimer();
        return;
      }

      const elapsed = Date.now() - focusState.startTime;
      const remaining = Math.max(0, (focusState.duration * 1000) - elapsed);

      if (remaining <= 0) {
        endFocusSession();
        return;
      }

      const mins = Math.floor(remaining / 60000);
      const secs = Math.floor((remaining % 60000) / 1000);
      activeTimer.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

      // Update progress bar
      const progress = remaining / (focusState.duration * 1000);
      activeTimerProgress.style.width = `${progress * 100}%`;
    }, 1000);
  }

  function stopFocusTimer() {
    if (focusTimerInterval) {
      clearInterval(focusTimerInterval);
      focusTimerInterval = null;
    }
  }

  /**
   * Restore focus mode UI if session was already active.
   */
  async function restoreFocusState() {
    const resp = await chrome.runtime.sendMessage({ type: 'getFocusState' });
    const state = resp.focusState;
    if (state && state.active) {
      focusState = state;

      // Check if session hasn't expired
      const remaining = (state.duration * 1000) - (Date.now() - state.startTime);
      if (remaining > 0) {
        focusBgOverlay.classList.add('active');
        focusControls.classList.add('hidden');
        focusActive.classList.remove('hidden');
        focusToggle.classList.add('hidden');
        startAudio(state.selectedSound || 'rain');
        startFocusTimer();
      } else {
        // Session expired while page was closed
        await endFocusSession();
      }
    }
  }

  // ============================================================
  //  8. SETTINGS
  // ============================================================

  async function loadSettings() {
    const resp = await chrome.runtime.sendMessage({ type: 'getSettings' });
    settings = resp.settings;
    renderBlockedDomains();
    hibernationTimeout.value = settings.hibernationTimeout || 30;
  }

  function renderBlockedDomains() {
    blockedDomainsList.innerHTML = '';
    for (const domain of (settings.blockedDomains || [])) {
      const tag = document.createElement('div');
      tag.className = 'domain-tag';

      const text = document.createElement('span');
      text.textContent = domain;
      tag.appendChild(text);

      const removeBtn = document.createElement('button');
      removeBtn.className = 'remove-domain';
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', () => removeDomain(domain));
      tag.appendChild(removeBtn);

      blockedDomainsList.appendChild(tag);
    }
  }

  async function addDomain(domain) {
    domain = domain.trim().toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/\/.*$/, '');
    if (!domain) return;
    if (settings.blockedDomains.includes(domain)) return;

    settings.blockedDomains.push(domain);
    await chrome.runtime.sendMessage({
      type: 'updateSettings',
      settings: { blockedDomains: settings.blockedDomains }
    });
    renderBlockedDomains();
  }

  async function removeDomain(domain) {
    settings.blockedDomains = settings.blockedDomains.filter(d => d !== domain);
    await chrome.runtime.sendMessage({
      type: 'updateSettings',
      settings: { blockedDomains: settings.blockedDomains }
    });
    renderBlockedDomains();
  }

  async function updateHibernationTimeout(value) {
    const val = Math.max(5, Math.min(120, parseInt(value) || 30));
    settings.hibernationTimeout = val;
    await chrome.runtime.sendMessage({
      type: 'updateSettings',
      settings: { hibernationTimeout: val }
    });
  }

  // ============================================================
  //  9. PERSISTENCE
  // ============================================================

  async function saveState() {
    await chrome.storage.local.set({
      tabPositions,
      tabGroups
    });
  }

  async function loadState() {
    const data = await chrome.storage.local.get(['tabPositions', 'tabGroups']);
    tabPositions = data.tabPositions || {};
    tabGroups = data.tabGroups || {};
  }

  // ============================================================
  //  Event Listeners
  // ============================================================
  function setupEventListeners() {
    // Global mouse handlers for drag
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);

    // Tab events
    chrome.tabs.onCreated.addListener((tab) => {
      setTimeout(() => {
        if (!isSystemTab(tab)) {
          if (!tabPositions[tab.id]) {
            tabPositions[tab.id] = {
              x: 100 + Math.random() * (window.innerWidth - 300),
              y: 150 + Math.random() * (window.innerHeight - 400)
            };
          }
          allTabs.push(tab);
          createOrbElement(tab);
          tabCountNum.textContent = allTabs.length;
          saveState();
        }
      }, 300);
    });

    chrome.tabs.onRemoved.addListener(removeOrb);

    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (changeInfo.title || changeInfo.favIconUrl || changeInfo.url) {
        updateOrb(tabId, tab);
      }
    });

    // Focus panel toggle
    focusToggle.addEventListener('click', () => {
      focusControls.classList.toggle('hidden');
    });

    // Duration adjustment
    timerMinus.addEventListener('click', () => {
      focusDurationMinutes = Math.max(MIN_FOCUS_DURATION, focusDurationMinutes - FOCUS_STEP);
      focusDurationVal.textContent = focusDurationMinutes;
    });

    timerPlus.addEventListener('click', () => {
      focusDurationMinutes = Math.min(MAX_FOCUS_DURATION, focusDurationMinutes + FOCUS_STEP);
      focusDurationVal.textContent = focusDurationMinutes;
    });

    // Audio selector
    $$('.audio-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        $$('.audio-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        selectedSound = btn.dataset.sound;

        // If focus is active, switch audio
        if (focusState.active) {
          startAudio(selectedSound);
        }
      });
    });

    // Volume control
    volumeSlider.addEventListener('input', () => {
      if (audioNodes) {
        const vol = parseInt(volumeSlider.value) / 100;
        audioNodes.gain.gain.setTargetAtTime(vol * 0.5, audioCtx.currentTime, 0.1);
      }
    });

    // Focus start/stop
    focusStartBtn.addEventListener('click', startFocusSession);
    focusStopBtn.addEventListener('click', endFocusSession);

    // Settings toggle
    settingsToggle.addEventListener('click', () => {
      settingsPanel.classList.toggle('hidden');
    });

    // Close settings when clicking outside
    document.addEventListener('click', (e) => {
      if (!settingsPanel.classList.contains('hidden') &&
          !settingsPanel.contains(e.target) &&
          e.target !== settingsToggle &&
          !settingsToggle.contains(e.target)) {
        settingsPanel.classList.add('hidden');
      }
    });

    // Add domain
    addDomainBtn.addEventListener('click', () => {
      addDomain(newDomainInput.value);
      newDomainInput.value = '';
    });

    newDomainInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        addDomain(newDomainInput.value);
        newDomainInput.value = '';
      }
    });

    // Hibernation timeout
    hibernationTimeout.addEventListener('change', (e) => {
      updateHibernationTimeout(e.target.value);
    });

    // Listen for storage changes (from other new tab instances or background)
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.focusState) {
        const newState = changes.focusState.newValue;
        if (newState && !newState.active && focusState.active) {
          // Session ended externally
          focusState.active = false;
          focusBgOverlay.classList.remove('active');
          focusActive.classList.add('hidden');
          focusControls.classList.add('hidden');
          focusToggle.classList.remove('hidden');
          stopAudio();
          stopFocusTimer();
        }
      }
    });

    // Window resize — update starfield
    window.addEventListener('resize', () => {
      // Starfield handles its own resize
    });
  }

  // ============================================================
  //  INITIALIZATION
  // ============================================================
  async function init() {
    // Start visual elements immediately
    initStarfield();
    updateClock();
    setInterval(updateClock, 10000);

    // Load persisted state
    await loadState();
    await loadSettings();

    // Load and render tabs
    await loadTabs();

    // Setup all event listeners
    setupEventListeners();

    // Restore focus mode if active
    await restoreFocusState();

    // Start hibernation visual check interval
    updateHibernationVisuals();
    setInterval(updateHibernationVisuals, 30000); // check every 30s
  }

  // Kick off
  init().catch(err => console.error('[ZenFocus] Init error:', err));

})();
