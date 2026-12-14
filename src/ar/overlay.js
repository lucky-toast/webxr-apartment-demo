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
  let toastTimer = null;

  const emit = (name, detail) => events.dispatchEvent(new CustomEvent(name, { detail }));

  shieldFromXrSelect(exitButton);
  exitButton.addEventListener('click', () => emit('exit'));

  return {
    on(name, listener) {
      events.addEventListener(name, event => listener(event.detail));
    },
    setHint(text) {
      if (hint.textContent === text) return;
      hint.textContent = text;
      hint.hidden = !text;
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
