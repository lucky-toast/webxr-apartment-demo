import { loadPlans, describePlan, formatArea } from './plans.js';
import { planToSvg } from './plan2d.js';

const AR_UNSUPPORTED_MESSAGE = 'AR needs Chrome on an ARCore-supported Android phone.';

const plansContainer = document.getElementById('plans');
const loadError = document.getElementById('load-error');
const arStatus = document.getElementById('ar-status');
const openArButton = document.getElementById('open-ar');

let loadedPlans = [];
let arStarting = false;

async function detectArSupport() {
  try {
    return Boolean(await navigator.xr?.isSessionSupported('immersive-ar'));
  } catch {
    return false;
  }
}

function showArSupport(isSupported) {
  document.body.dataset.ar = isSupported ? 'supported' : 'unsupported';
  arStatus.hidden = isSupported;
  arStatus.textContent = isSupported ? '' : AR_UNSUPPORTED_MESSAGE;
}

function setArBusy(isBusy) {
  arStarting = isBusy;
  document.querySelectorAll('.ar-only').forEach(button => {
    button.disabled = isBusy;
  });
}

async function startAr(planId) {
  if (arStarting) return;
  setArBusy(true);
  try {
    const { startArSession } = await import('./ar/session.js');
    await startArSession({
      plans: loadedPlans,
      initialPlanId: planId,
      overlayRoot: document.getElementById('ar-overlay'),
      onEnd: () => setArBusy(false)
    });
  } catch (error) {
    setArBusy(false);
    arStatus.hidden = false;
    arStatus.textContent = `Could not start AR: ${error.message}`;
  }
}

function createPlanCard(plan) {
  const { title, subtitle } = describePlan(plan);
  const card = document.createElement('article');
  card.className = 'plan-card';
  card.innerHTML = `
    <div class="plan-visual">
      <div class="plan-2d">${planToSvg(plan)}</div>
    </div>
    <div class="plan-body">
      <div>
        <h2 class="plan-title"></h2>
        <p class="plan-subtitle"></p>
        <p class="plan-area"></p>
      </div>
      <button class="button button-primary ar-only" type="button">View in AR</button>
    </div>`;
  card.querySelector('.plan-title').textContent = title;
  card.querySelector('.plan-subtitle').textContent = subtitle;
  card.querySelector('.plan-area').textContent = formatArea(plan);
  card.querySelector('.ar-only').addEventListener('click', () => startAr(plan.id));
  return card;
}

function createLegend() {
  const legend = document.createElement('ul');
  legend.className = 'plan-legend';
  legend.innerHTML = `
    <li style="--swatch: var(--door)">Doors</li>
    <li style="--swatch: var(--window)">Windows</li>
    <li style="--swatch: #bccad8">Furniture</li>`;
  return legend;
}

async function renderPlans() {
  try {
    loadedPlans = await loadPlans();
    plansContainer.before(createLegend());
    plansContainer.replaceChildren(...loadedPlans.map(createPlanCard));
  } catch (error) {
    loadError.hidden = false;
    loadError.textContent = error.message;
  } finally {
    plansContainer.removeAttribute('aria-busy');
  }
}

openArButton.addEventListener('click', () => startAr(null));
renderPlans();
detectArSupport().then(showArSupport);
