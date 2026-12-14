import { describePlan } from '../plans.js';

const TOAST_DURATION_MS = 2400;

function shieldFromXrSelect(element) {
  element.addEventListener('beforexrselect', event => event.preventDefault());
}

export function createOverlay(root) {
  const events = new EventTarget();
  const hint = root.querySelector('.ar-hint');
  const toast = root.querySelector('.ar-toast');
  const notice = root.querySelector('.ar-notice');
  const exitButton = root.querySelector('.ar-exit');
  const picker = root.querySelector('.ar-picker');
  let toastTimer = null;

  const emit = (name, detail) => events.dispatchEvent(new CustomEvent(name, { detail }));

  shieldFromXrSelect(exitButton);
  exitButton.addEventListener('click', () => emit('exit'));

  shieldFromXrSelect(picker);
  picker.addEventListener('click', event => {
    const chip = event.target.closest('.ar-chip');
    if (chip && !chip.disabled) emit('pick', { planId: chip.dataset.planId });
  });

  return {
    on(name, listener) {
      events.addEventListener(name, event => listener(event.detail));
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
      clearTimeout(toastTimer);
      toast.hidden = true;
      notice.hidden = true;
      hint.hidden = true;
      hint.textContent = '';
    }
  };
}
