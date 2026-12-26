declare function acquireVsCodeApi(): { postMessage(m: unknown): void };

const api = acquireVsCodeApi();
const form = document.getElementById('form') as HTMLFormElement;

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const el = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  api.postMessage({
    type: 'apply',
    form: {
      provider: el('provider').value,
      copilot: el('copilot').value,
      claude: el('claude').value,
      pi: el('pi').value,
      herdr: el('herdr').value,
      activeCount: Number(el('activeCount').value),
      mode: el('mode').value,
      anchor: el('anchor').value,
      globalSize: Number(el('globalSize').value),
      attention: el('attention').checked,
      bell: el('bell').checked,
    },
  });
});

for (const button of document.querySelectorAll<HTMLButtonElement>('button[data-action]')) {
  button.addEventListener('click', () => api.postMessage({ type: button.dataset.action }));
}
