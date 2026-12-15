import { describePlan } from '../plans.js';

const TOAST_DURATION_MS = 2400;

function shieldFromXrSelect(element, signal) {
  element.addEventListener('beforexrselect', event => event.preventDefault(), { signal });
}

export function createOverlay(root) {
  const events = new EventTarget();
  const hint = root.querySelector('.ar-hint');
  const toast = root.querySelector('.ar-toast');
  const notice = root.querySelector('.ar-notice');
  const exitButton = root.querySelector('.ar-exit');
  const picker = root.querySelector('.ar-picker');
  const actionBar = root.querySelector('.ar-actions');
  const handStatus = root.querySelector('.ar-hand-status');
  const visibilityButton = actionBar.querySelector('[data-action="toggle-visibility"]');
  let toastTimer = null;
  // One short status per experimental feature (camera hands, depth), shown together on one line.
  const statuses = new Map();
  // The overlay's elements outlive each AR session: dispose() removes this session's listeners from them.
  const listeners = new AbortController();
  const { signal } = listeners;

  const emit = (name, detail) => events.dispatchEvent(new CustomEvent(name, { detail }));

  shieldFromXrSelect(exitButton, signal);
  exitButton.addEventListener('click', () => emit('exit'), { signal });

  shieldFromXrSelect(picker, signal);
  picker.addEventListener('click', event => {
    const chip = event.target.closest('.ar-chip');
    if (chip && !chip.disabled) emit('pick', { planId: chip.dataset.planId });
  }, { signal });

  shieldFromXrSelect(actionBar, signal);
  actionBar.addEventListener('click', event => {
    const button = event.target.closest('[data-action]');
    if (button) emit(button.dataset.action);
  }, { signal });

  return {
    on(name, listener) {
      events.addEventListener(name, event => listener(event.detail), { signal });
    },
    setHint(text) {
      if (hint.textContent === text) return;
      hint.textContent = text;
      hint.hidden = !text;
    },
    renderPicker({ plans, armedPlanId, placedPlanIds }) {
      picker.replaceChildren(
        ...plans.map(plan => {
          const { title, subtitle } = describePlan(plan);
          const isPlaced = placedPlanIds.has(plan.id);
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'ar-chip';
          chip.dataset.planId = plan.id;
          chip.disabled = isPlaced;
          chip.setAttribute('aria-pressed', String(plan.id === armedPlanId));
          chip.innerHTML = '<span class="ar-chip-title"></span><span class="ar-chip-detail"></span>';
          chip.querySelector('.ar-chip-title').textContent = title;
          chip.querySelector('.ar-chip-detail').textContent = isPlaced ? 'Placed' : subtitle;
          return chip;
        })
      );
    },
    showActions({ hidden }) {
      visibilityButton.textContent = hidden ? 'Show' : 'Hide';
      actionBar.hidden = false;
    },
    hideActions() {
      actionBar.hidden = true;
    },
    setStatus(source, text, ok = false) {
      if (text) statuses.set(source, { text, ok });
      else statuses.delete(source);
      const line = [...statuses.values()].map(status => status.text).join(' · ');
      if (handStatus.textContent !== line) handStatus.textContent = line;
      handStatus.hidden = !line;
      handStatus.dataset.found = String(statuses.size > 0 && [...statuses.values()].every(status => status.ok));
    },
    setNotice(text) {
      notice.textContent = text;
      notice.hidden = !text;
    },
    flash(text) {
      toast.textContent = text;
      toast.hidden = false;
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.hidden = true;
      }, TOAST_DURATION_MS);
    },
    dispose() {
      listeners.abort();
      clearTimeout(toastTimer);
      toast.hidden = true;
      actionBar.hidden = true;
      notice.hidden = true;
      hint.hidden = true;
      hint.textContent = '';
      statuses.clear();
      handStatus.hidden = true;
      handStatus.textContent = '';
    }
  };
}
