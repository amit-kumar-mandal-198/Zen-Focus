/**
 * ZenFocus — Blocked Domain Page Logic
 * Displays session timer, rotating encouragement messages,
 * and floating ambient particles.
 */
(function () {
  'use strict';

  // --- Encouragement messages ---
  const MESSAGES = [
    "You're doing great. Stay with it.",
    "Deep breaths. You've got this.",
    "Focus is a superpower. Keep going.",
    "This moment of restraint is growth.",
    "Your future self will thank you.",
    "Stay present. Stay powerful.",
    "Distractions fade. Progress remains.",
    "One more minute of focus changes everything.",
    "Breathe in clarity. Breathe out distraction.",
    "You chose focus. That's already a win.",
  ];

  const BREATHING = [
    "Breathe in…",
    "Hold…",
    "Breathe out…",
    "Hold…",
  ];

  let breathIndex = 0;
  const msgEl = document.querySelector('.blocked-message');
  const encourageEl = document.getElementById('encouragement');
  const timerEl = document.getElementById('session-timer');
  const goBackBtn = document.getElementById('go-back-btn');

  // --- Breathing text cycle (synced with 6s CSS animation) ---
  function cycleBreathing() {
    if (msgEl) {
      msgEl.textContent = BREATHING[breathIndex % BREATHING.length];
      breathIndex++;
    }
  }
  setInterval(cycleBreathing, 1500);
  cycleBreathing();

  // --- Encouragement rotation ---
  let msgIndex = 0;
  function cycleEncouragement() {
    if (encourageEl) {
      encourageEl.style.opacity = '0';
      setTimeout(() => {
        msgIndex = (msgIndex + 1) % MESSAGES.length;
        encourageEl.textContent = MESSAGES[msgIndex];
        encourageEl.style.opacity = '0.8';
      }, 400);
    }
  }
  setInterval(cycleEncouragement, 8000);

  // --- Go back button ---
  if (goBackBtn) {
    goBackBtn.addEventListener('click', () => {
      if (history.length > 1) {
        history.back();
      } else {
        window.close();
      }
    });
  }

  // --- Session timer ---
  function updateTimer() {
    chrome.storage.local.get(['focusState'], (result) => {
      const state = result.focusState;
      if (!state || !state.active) {
        if (timerEl) timerEl.textContent = 'Session ended';
        return;
      }

      const elapsed = Date.now() - state.startTime;
      const remaining = Math.max(0, (state.duration * 1000) - elapsed);

      if (remaining <= 0) {
        if (timerEl) timerEl.textContent = '00:00';
        return;
      }

      const mins = Math.floor(remaining / 60000);
      const secs = Math.floor((remaining % 60000) / 1000);
      if (timerEl) {
        timerEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
      }
    });
  }

  updateTimer();
  setInterval(updateTimer, 1000);

  // --- Listen for focus mode ending ---
  chrome.storage.onChanged.addListener((changes) => {
    if (changes.focusState) {
      const newState = changes.focusState.newValue;
      if (!newState || !newState.active) {
        // Focus session ended — show message and redirect
        if (timerEl) timerEl.textContent = '✓ Session Complete';
        const encourageEl2 = document.getElementById('encouragement');
        if (encourageEl2) encourageEl2.textContent = 'Great work! You can browse freely now.';

        const title = document.querySelector('.blocked-title');
        if (title) title.textContent = 'Session Complete!';

        const subtitle = document.querySelector('.blocked-subtitle');
        if (subtitle) subtitle.textContent = 'Your focus session has ended.';

        // Auto-close after a moment
        setTimeout(() => {
          if (history.length > 1) {
            history.back();
          }
        }, 3000);
      }
    }
  });

  // --- Floating particles ---
  function createParticles() {
    const container = document.querySelector('.blocked-container');
    if (!container) return;

    for (let i = 0; i < 20; i++) {
      const particle = document.createElement('div');
      particle.className = 'blocked-particle';
      particle.style.left = Math.random() * 100 + '%';
      particle.style.bottom = '-10px';
      particle.style.animationDelay = Math.random() * 8 + 's';
      particle.style.animationDuration = (6 + Math.random() * 6) + 's';
      particle.style.width = (2 + Math.random() * 3) + 'px';
      particle.style.height = particle.style.width;
      particle.style.opacity = '0';
      container.appendChild(particle);
    }
  }

  createParticles();
})();
